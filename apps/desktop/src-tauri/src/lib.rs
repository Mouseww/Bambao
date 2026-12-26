use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager, RunEvent};

mod keepalive;
mod mirrors;
mod runtimes;
#[cfg(desktop)]
mod legacy_id;
#[cfg(desktop)]
mod shell_update;
#[cfg(windows)]
mod process_guard;
#[cfg(windows)]
mod server_exe;
#[cfg(windows)]
mod win_frame;

/// What the updater plugin's own `check` returns, so the JS `Update` class can drive the download and install.
#[cfg(desktop)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateMeta {
    rid: tauri::ResourceId,
    current_version: String,
    version: String,
    date: Option<String>,
    body: Option<String>,
    raw_json: serde_json::Value,
}

/// Checks the given manifest URLs instead of the configured endpoints (the preview channel lives in a pre-release, which
/// `releases/latest` never serves). `mirror` is the prefix the package is downloaded through (see `mirrors`). The package
/// must still be signed with the app's updater key.
#[cfg(desktop)]
#[tauri::command]
async fn updater_check_at<R: tauri::Runtime>(webview: tauri::Webview<R>, endpoints: Vec<String>, mirror: String) -> Result<Option<UpdateMeta>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let urls = endpoints.iter().map(|u| u.parse::<tauri::Url>()).collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    let updater = webview.updater_builder().endpoints(urls).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
    let Some(mut update) = updater.check().await.map_err(|e| e.to_string())? else { return Ok(None) };
    update.download_url = mirrors::through(&mirror, update.download_url.as_str()).parse::<tauri::Url>().map_err(|e| e.to_string())?;
    Ok(Some(UpdateMeta {
        current_version: update.current_version.clone(),
        version: update.version.clone(),
        date: update.date.map(|d| d.to_string()),
        body: update.body.clone(),
        raw_json: update.raw_json.clone(),
        rid: webview.resources_table().add(update),
    }))
}

#[cfg(desktop)]
mod tray;

#[cfg(target_os = "android")]
mod android;

#[derive(Clone, Serialize)]
struct BackendInfo {
    port: u16,
    token: String,
}

enum Status {
    Idle,
    Starting,
    Ready(BackendInfo),
    Failed(String),
}

#[derive(Clone)]
struct Backend {
    status: Arc<(Mutex<Status>, Condvar)>,
    child: Arc<Mutex<Option<Child>>>,
    /// Set once the page asks for the local server; a prestarted server nobody asked for is stopped again.
    requested: Arc<AtomicBool>,
    /// Address and token of the last server that came up. A restarted one takes them over, so the open page just reconnects.
    last: Arc<Mutex<Option<BackendInfo>>>,
    /// The last lines the server printed to stderr.
    stderr: Arc<Mutex<Vec<String>>>,
    /// How the previous server ended when nobody stopped it. The next one writes it to the error log: a server that runs out of
    /// memory or is killed from outside cannot log that itself.
    crash: Arc<Mutex<Option<String>>>,
    /// Held while the server is started or stopped, so the page and `supervise` never do it at the same time.
    lifecycle: Arc<Mutex<()>>,
    /// Counts up whenever a server is ended: whoever looks after an earlier one knows it is no longer its business.
    generation: Arc<AtomicU64>,
    /// Servers in a row that died soon after they came up.
    short_lives: Arc<AtomicU32>,
    /// What the last update check asked by the server found (see `shell_update`).
    #[cfg(desktop)]
    update: Arc<Mutex<Option<shell_update::Pending>>>,
}

const STDERR_LINES: usize = 40;
/// Characters kept per line: the lines travel in an environment variable, whose size is limited.
const STDERR_LINE_CHARS: usize = 200;

impl Backend {
    fn new() -> Self {
        Self {
            status: Arc::new((Mutex::new(Status::Idle), Condvar::new())),
            child: Arc::new(Mutex::new(None)),
            requested: Arc::new(AtomicBool::new(false)),
            last: Arc::new(Mutex::new(None)),
            stderr: Arc::new(Mutex::new(Vec::new())),
            crash: Arc::new(Mutex::new(None)),
            lifecycle: Arc::new(Mutex::new(())),
            generation: Arc::new(AtomicU64::new(0)),
            short_lives: Arc::new(AtomicU32::new(0)),
            #[cfg(desktop)]
            update: Arc::new(Mutex::new(None)),
        }
    }

    /// Writes one line to the server's stdin (the app and the server talk over it and its stdout).
    #[cfg(desktop)]
    fn tell(&self, line: &str) {
        if let Some(stdin) = self.child.lock().unwrap().as_mut().and_then(|c| c.stdin.as_mut()) {
            let _ = stdin.write_all(line.as_bytes());
            let _ = stdin.flush();
        }
    }

    fn set(&self, status: Status) {
        let (lock, cvar) = &*self.status;
        *lock.lock().unwrap() = status;
        cvar.notify_all();
    }

    /// Atomically claims the right to spawn: true if the caller should start the server now.
    fn claim_start(&self) -> bool {
        let (lock, _) = &*self.status;
        let mut guard = lock.lock().unwrap();
        if matches!(*guard, Status::Idle | Status::Failed(_)) {
            *guard = Status::Starting;
            true
        } else {
            false
        }
    }

    fn wait(&self, timeout: Duration) -> Result<BackendInfo, String> {
        let (lock, cvar) = &*self.status;
        let guard = lock.lock().unwrap();
        let (guard, _) = cvar
            .wait_timeout_while(guard, timeout, |s| matches!(s, Status::Starting))
            .unwrap();
        match &*guard {
            Status::Ready(info) => Ok(info.clone()),
            Status::Failed(e) => Err(e.clone()),
            Status::Idle => Err("本地后端未启动".into()),
            Status::Starting => Err("本地后端启动超时".into()),
        }
    }

    /// The server this app started is still running (it has not exited and was not stopped).
    fn alive(&self) -> bool {
        self.child.lock().unwrap().as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)))
    }

    /// Ends the server for good: nothing starts it again until somebody asks for it.
    fn stop(&self) {
        let _guard = self.lifecycle.lock().unwrap();
        self.kill();
        self.set(Status::Idle);
    }

    fn is_current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation
    }

    /// The caller holds `lifecycle`.
    fn kill(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(mut child) = self.child.lock().unwrap().take() {
            // Already gone before anyone stopped it: remember how.
            if let Ok(Some(status)) = child.try_wait() {
                let lines = self.stderr.lock().unwrap().join("\n");
                *self.crash.lock().unwrap() = Some(format!("{status}\n{lines}").trim().to_string());
            }
            // The server's own children (MCP servers, plugin scripts, tools run with the bundled node) would outlive a plain
            // kill and keep node.exe and native modules locked, so an update could not overwrite them.
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("taskkill")
                    .args(["/PID", &child.id().to_string(), "/T", "/F"])
                    .creation_flags(0x0800_0000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn random_token() -> String {
    let mut buf = [0u8; 32];
    getrandom::fill(&mut buf).expect("OS RNG unavailable");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// Node cannot resolve Windows verbatim paths (`\\?\D:\...`), which Tauri's resource_dir returns.
#[cfg(not(target_os = "android"))]
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

/// Resolution order: BAMBAO_SERVER_ENTRY, bundled resource, then the repo source in debug builds.
#[cfg(not(target_os = "android"))]
fn server_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Some(p) = env_var_os("SERVER_ENTRY") {
        return Some(PathBuf::from(p));
    }
    if let Ok(dir) = app.path().resource_dir() {
        let bundled = dir.join("server").join("main.js");
        if bundled.exists() {
            return Some(strip_verbatim(bundled));
        }
    }
    if cfg!(debug_assertions) {
        let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../server/src/main.ts");
        if dev.exists() {
            return Some(dev);
        }
    }
    None
}

/// What to run and how: the runtime, the server script, extra environment and an optional working directory.
struct Launch {
    node: PathBuf,
    entry: PathBuf,
    env: Vec<(&'static str, std::ffi::OsString)>,
    /// Variables from on-demand runtimes (GOROOT, CARGO_HOME, ...); names come from the manifest, so they are owned.
    extra_env: Vec<(String, std::ffi::OsString)>,
    cwd: Option<PathBuf>,
}

/// True when `p` is an executable file we could actually spawn.
fn is_executable(p: &std::path::Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p)
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        p.is_file()
    }
}

const NODE_EXE: &str = if cfg!(windows) { "node.exe" } else { "node" };

/// First `node` on the given PATH entries, recording every candidate it looked at for error messages.
#[cfg(not(target_os = "android"))]
fn find_node_in(path: Option<std::ffi::OsString>, tried: &mut Vec<String>) -> Option<PathBuf> {
    for dir in std::env::split_paths(&path?) {
        let candidate = dir.join(NODE_EXE);
        tried.push(candidate.display().to_string());
        if is_executable(&candidate) {
            return Some(candidate);
        }
    }
    None
}

/// Thin wrappers (nvm, volta, asdf, fnm) install `node` as a shim that needs its own tool directory on PATH,
/// so the directories we found are also handed to the child process.
#[cfg(not(target_os = "android"))]
fn node_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        // GUI launches (Finder, Dock, Login Items) get a minimal PATH: no Homebrew, nvm or MacPorts.
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"].map(PathBuf::from));
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        dirs.push(home.join(".volta/bin"));
        dirs.push(home.join(".asdf/shims"));
        dirs.push(home.join(".local/share/fnm/aliases/default/bin"));
        dirs.push(home.join("n/bin"));
        // nvm keeps versions under ~/.nvm/versions/node/vX.Y.Z/bin; prefer the default alias, then the newest.
        let versions = home.join(".nvm/versions/node");
        let default_alias = std::fs::read_to_string(home.join(".nvm/alias/default"))
            .ok()
            .map(|s| s.trim().trim_start_matches('v').to_string())
            .filter(|s| !s.is_empty());
        let mut found: Vec<(Option<u64>, PathBuf)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(&versions) {
            for entry in rd.flatten() {
                let bin = entry.path().join("bin");
                let name = entry.file_name().to_string_lossy().into_owned();
                let version = name.trim_start_matches('v');
                let matches_default = default_alias.as_deref().is_some_and(|d| version == d || version.starts_with(&format!("{d}.")));
                let major = version.split('.').next().and_then(|s| s.parse().ok());
                found.push((matches_default.then_some(u64::MAX).or(major), bin));
            }
        }
        found.sort_by(|a, b| b.0.cmp(&a.0));
        dirs.extend(found.into_iter().map(|(_, p)| p));
    }
    dirs
}

/// The oldest Node the server runs on (the same floor as `engines` in package.json).
#[cfg(not(target_os = "android"))]
const MIN_NODE: (u32, u32) = (22, 19);

/// `v22.19.0` -> (22, 19).
#[cfg(not(target_os = "android"))]
fn parse_node_version(text: &str) -> Option<(u32, u32)> {
    let mut parts = text.trim().trim_start_matches('v').split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

/// Asks the binary for its version: a stale `node` from years ago would otherwise fail later with a confusing syntax error.
#[cfg(not(target_os = "android"))]
fn node_is_new_enough(node: &std::path::Path) -> bool {
    let mut cmd = Command::new(node);
    cmd.arg("--version").stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(out) = cmd.output() else { return false };
    out.status.success() && parse_node_version(&String::from_utf8_lossy(&out.stdout)).is_some_and(|v| v >= MIN_NODE)
}

/// A suitable Node already on this machine (PATH, then the usual install locations), with the directories its shims need on PATH.
#[cfg(not(target_os = "android"))]
pub(crate) fn system_node() -> Option<(PathBuf, Vec<PathBuf>)> {
    let mut tried: Vec<String> = Vec::new();
    if let Some(found) = find_node_in(std::env::var_os("PATH"), &mut tried) {
        if node_is_new_enough(&found) {
            return Some((found, node_dirs()));
        }
    }
    node_dirs().into_iter().map(|d| d.join(NODE_EXE)).find(|c| is_executable(c) && node_is_new_enough(c)).map(|c| (c, node_dirs()))
}

/// Locates the `node` that runs the server. `BAMBAO_NODE` wins, then the runtime installed from the app, then one the
/// machine already has. The installer ships none: with nothing usable the error asks the UI to offer the install
/// (`SETUP_NEEDED:node`, see `setup_needed`). Returns the binary and the directories to prepend to the child PATH.
#[cfg(not(target_os = "android"))]
fn resolve_node(app: &tauri::AppHandle) -> Result<(PathBuf, Vec<PathBuf>, Vec<PathBuf>), String> {
    if let Some(custom) = env_var_os("NODE").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(custom);
        // A bare name is left to the OS path search; an explicit path is checked before we try to run it.
        if p.components().count() > 1 && !is_executable(&p) {
            return Err(format!("BAMBAO_NODE 指向的 Node 不可执行：{}", p.display()));
        }
        return Ok((p, Vec::new(), Vec::new()));
    }
    if let Some(node) = runtimes::installed_node(app).filter(|p| is_executable(p)) {
        // npm and npx sit next to it and the agent installer needs them on PATH; appended, so a tool the user installed still wins.
        let dir = node.parent().map(PathBuf::from).into_iter().collect();
        return Ok((node, Vec::new(), dir));
    }
    if let Some((node, dirs)) = system_node() {
        return Ok((node, dirs, Vec::new()));
    }
    Err(setup_needed(&["node"]))
}

/// The error the UI recognises as "components have to be installed first" rather than a crash:
/// `SETUP_NEEDED:node,pi-agent` on the first line (runtime ids, see runtimes.json), a plain-language note after it.
#[cfg(not(target_os = "android"))]
fn setup_needed(missing: &[&str]) -> String {
    let names: Vec<&str> = missing.iter().map(|m| if *m == "node" { "Node.js（≥ 22.19）" } else { "PI Agent" }).collect();
    format!("SETUP_NEEDED:{}\n安装包不再自带运行环境，需要先安装：{}", missing.join(","), names.join("、"))
}

/// Homebrew and version managers put node outside the PATH a GUI launch inherits, so the child gets
/// those directories prepended: npm, npx and any tool the agent runs then resolve too.
/// `append` goes last, after the inherited PATH (the app-installed Node's folder, so npm resolves without shadowing the user's tools).
#[cfg(not(target_os = "android"))]
fn node_env(prepend: Vec<PathBuf>, append: Vec<PathBuf>) -> Vec<(&'static str, std::ffi::OsString)> {
    if prepend.is_empty() && append.is_empty() {
        return Vec::new();
    }
    let mut parts = prepend;
    if let Some(existing) = std::env::var_os("PATH") {
        parts.extend(std::env::split_paths(&existing));
    }
    parts.extend(append);
    match std::env::join_paths(parts) {
        Ok(joined) => vec![("PATH", joined)],
        Err(_) => Vec::new(),
    }
}

/// Reads a setting that used to be named `PROMETHEUS_<NAME>` and is now `BAMBAO_<NAME>`: the new name wins, the old one still works.
pub(crate) fn env_var_os(name: &str) -> Option<std::ffi::OsString> {
    std::env::var_os(format!("BAMBAO_{name}")).or_else(|| std::env::var_os(format!("PROMETHEUS_{name}")))
}

#[cfg(not(target_os = "android"))]
fn launch_target(app: &tauri::AppHandle) -> Result<Launch, String> {
    let entry = server_entry(app).ok_or("找不到 Bambao 服务端入口（可设置 BAMBAO_SERVER_ENTRY）")?;
    // Node.js is the one thing the server cannot start without. The PI agent is optional like any other agent runtime: when it
    // is installed (from the app) the server is told where, and without it the server starts and offers the install.
    let (node, mut prepend, append) = resolve_node(app)?;
    // Runtimes the user installed from the app win over whatever else is on PATH.
    let (rt_bins, mut extra_env) = runtimes::desktop_env(app);
    prepend.splice(0..0, rt_bins);
    if let Some(dir) = runtimes::pi_dir(app) {
        extra_env.push(("BAMBAO_PI_DIR".to_string(), dir.into_os_string()));
    }
    let cwd = if env_var_os("CWD").is_none() { app.path().home_dir().ok() } else { None };
    Ok(Launch { node, entry, env: node_env(prepend, append), extra_env, cwd })
}

#[cfg(target_os = "android")]
fn launch_target(app: &tauri::AppHandle) -> Result<Launch, String> {
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let runtime = android::prepare(&data)?;
    // The server data used to live in `prometheus` next to these; the folder is renamed once, in place.
    let home_dir = data.join("bambao");
    let old_home_dir = data.join("prometheus");
    if old_home_dir.is_dir() && !home_dir.exists() {
        let _ = std::fs::rename(&old_home_dir, &home_dir);
    }
    let (home, tmp) = (data.join("home"), data.join("tmp"));
    // Prefer shared storage so the user can see the files; that needs "all files access", which the app asks for on first launch.
    let work = android::workspace_dir(&data);
    for d in [&home, &tmp, &work] {
        std::fs::create_dir_all(d).map_err(|e| format!("无法创建目录：{e}"))?;
    }
    let mut env: Vec<(&'static str, std::ffi::OsString)> = vec![
        ("HOME", home.into()),
        ("TMPDIR", tmp.into()),
        ("BAMBAO_HOME", home_dir.into()),
        ("BAMBAO_CWD", work.clone().into()),
        ("LD_LIBRARY_PATH", runtime.lib_dir.clone().into()),
    ];
    let rt_root = runtimes::root_dir(app)?;
    let guest_ids = runtimes::installed_guest_ids(app);
    env.extend(android::tool_env(&data, &runtime, &rt_root, &guest_ids));
    Ok(Launch { node: runtime.node, entry: runtime.entry, env, extra_env: Vec::new(), cwd: Some(work) })
}

fn spawn_backend(app: &tauri::AppHandle, backend: &Backend) -> Result<(), String> {
    let launch = launch_target(app)?;
    let node = launch.node.to_string_lossy().into_owned();
    // Whatever is left of the previous server must be gone before the new one asks for its port.
    backend.kill();
    let last = backend.last.lock().unwrap().clone();
    let token = last.as_ref().map_or_else(random_token, |l| l.token.clone());

    let exit_note = exit_note_file(app);
    let crash = backend.crash.lock().unwrap().take().or_else(|| exit_note.as_ref().and_then(|f| std::fs::read_to_string(f).ok()));
    let command = |program: &std::path::Path| {
        let mut cmd = Command::new(program);
        cmd.arg(&launch.entry)
            .env("BAMBAO_HOST", "127.0.0.1")
            .env("BAMBAO_PORT", "0")
            .env("BAMBAO_TOKEN", &token)
            .env("BAMBAO_PARENT_WATCH", "1")
            .env("BAMBAO_APP_VERSION", app.package_info().version.to_string())
            .envs(launch.env.iter().map(|(k, v)| (k, v)))
            .envs(launch.extra_env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // The server may ask this app to update itself (a browser or another device is driving it).
        #[cfg(desktop)]
        cmd.env("BAMBAO_SHELL_UPDATE", "1");
        if program != launch.node {
            cmd.env("BAMBAO_NODE_EXE", &launch.node);
        }
        if let Some(last) = &last {
            cmd.env("BAMBAO_PREFERRED_PORT", last.port.to_string());
        }
        if let Some(crash) = &crash {
            cmd.env("BAMBAO_LAST_EXIT", crash);
        }
        // `tauri dev` serves the UI from the Vite dev server, whose origin the server would otherwise reject.
        if cfg!(debug_assertions) && env_var_os("ALLOWED_ORIGINS").is_none() {
            cmd.env("BAMBAO_ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173");
        }
        if let Some(dir) = &launch.cwd {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    };
    // Its own process name keeps it out of reach of `taskkill /IM node.exe`; where that cannot be had, plain node does.
    #[cfg(windows)]
    let named = app.path().app_local_data_dir().ok().and_then(|d| server_exe::named_node(&launch.node, &d.join("server-bin")));
    #[cfg(not(windows))]
    let named: Option<PathBuf> = None;
    let spawned = named.and_then(|exe| command(&exe).spawn().ok()).map_or_else(|| command(&launch.node).spawn(), Ok);

    let mut child = spawned.map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("找不到 Node（node）：{e}。请安装 Node ≥ 22.19，或设置 BAMBAO_NODE 指向 node 的完整路径"),
        _ => format!("无法启动 Node（{node}）：{e}。请确认它是可执行的 Node ≥ 22.19，或设置 BAMBAO_NODE"),
    })?;
    let stdout = child.stdout.take().ok_or("无法读取后端输出")?;
    let stderr = child.stderr.take().ok_or("无法读取后端输出")?;
    #[cfg(windows)]
    if let Err(e) = process_guard::end_with_app(&child).and_then(|()| process_guard::protect(&child)) {
        eprintln!("[prometheus] the server process could not be protected: {e}");
    }
    *backend.child.lock().unwrap() = Some(child);
    let generation = backend.generation.load(Ordering::SeqCst);
    // The new server has it now and writes it to its error log.
    if let Some(file) = exit_note {
        let _ = std::fs::remove_file(file);
    }

    let stderr_tail = backend.stderr.clone();
    stderr_tail.lock().unwrap().clear();
    let stderr_thread = {
        let tail = stderr_tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { break };
                eprintln!("[server] {line}");
                let mut t = tail.lock().unwrap();
                t.push(line.chars().filter(|c| !c.is_control()).take(STDERR_LINE_CHARS).collect());
                if t.len() > STDERR_LINES {
                    t.remove(0);
                }
            }
        })
    };

    let backend = backend.clone();
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let mut ready = false;
        // Keep draining after READY so a full pipe never blocks the server.
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            #[cfg(desktop)]
            if let Some(request) = line.strip_prefix("BAMBAO_UPDATE ") {
                shell_update::handle(app_handle.clone(), backend.clone(), request);
                continue;
            }
            if !ready {
                // Stage markers from the server, shown on the launch screen.
                if let Some(stage) = line.strip_prefix("BAMBAO_PROGRESS ") {
                    let _ = app_handle.emit("backend-progress", stage.trim());
                    continue;
                }
                if let Some(port) = line.strip_prefix("BAMBAO_READY ").and_then(|p| p.trim().parse().ok()) {
                    ready = true;
                    if backend.is_current(generation) {
                        let info = BackendInfo { port, token: token.clone() };
                        *backend.last.lock().unwrap() = Some(info.clone());
                        backend.set(Status::Ready(info));
                        let (app, backend) = (app_handle.clone(), backend.clone());
                        std::thread::spawn(move || supervise(&app, &backend, generation, port));
                    }
                    continue;
                }
            }
            println!("[server] {line}");
        }
        if !ready {
            let _ = stderr_thread.join();
            let lines = stderr_tail.lock().unwrap().clone();
            let tail = lines[lines.len().saturating_sub(12)..].join("\n");
            let msg = if tail.trim().is_empty() {
                "本地后端在就绪前退出".to_string()
            } else {
                format!("本地后端在就绪前退出：\n{tail}")
            };
            // Stopped on purpose, or replaced already: its end says nothing about the server there is now.
            if backend.is_current(generation) {
                backend.set(Status::Failed(msg));
            }
        }
    });
    Ok(())
}

/// How the last server ended, for the case that the app is closed before the next one starts and can log it.
fn exit_note_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("server-last-exit.txt"))
}

/// Looks after one server from the moment it is up: when it dies, or stops answering for minutes, the next one is started at once at the
/// same address, and open pages reconnect by themselves. Ends when that server was stopped or replaced by somebody else.
fn supervise(app: &tauri::AppHandle, backend: &Backend, generation: u64, port: u16) {
    let started = Instant::now();
    let mut pulse = keepalive::Pulse::default();
    let mut probed = Instant::now();
    let reason = loop {
        std::thread::sleep(keepalive::CHECK_EVERY);
        if !backend.is_current(generation) {
            return;
        }
        let exited = backend.child.lock().unwrap().as_mut().and_then(|c| c.try_wait().ok().flatten());
        if let Some(status) = exited {
            break status.to_string();
        }
        // A debug build may sit at a breakpoint.
        if !cfg!(debug_assertions) && probed.elapsed() >= keepalive::PROBE_EVERY {
            let stuck = pulse.stuck(keepalive::answers(port));
            probed = Instant::now();
            if stuck {
                break "长时间没有响应，已强制结束".to_string();
            }
        }
    };

    let lived = started.elapsed();
    let short_lives = keepalive::short_lives(backend.short_lives.load(Ordering::SeqCst), lived);
    let ours = {
        let _guard = backend.lifecycle.lock().unwrap();
        if !backend.is_current(generation) {
            return;
        }
        backend.kill();
        backend.set(Status::Idle);
        backend.short_lives.store(short_lives, Ordering::SeqCst);
        let lines = backend.stderr.lock().unwrap().join("\n");
        let note = format!("{reason}（运行 {} 秒后）\n{lines}", lived.as_secs()).trim().to_string();
        if let Some(file) = exit_note_file(app) {
            let _ = std::fs::write(file, &note);
        }
        *backend.crash.lock().unwrap() = Some(note);
        backend.generation.load(Ordering::SeqCst)
    };

    std::thread::sleep(keepalive::restart_delay(short_lives));
    let _guard = backend.lifecycle.lock().unwrap();
    if !backend.is_current(ours) || !backend.claim_start() {
        return;
    }
    if let Err(e) = spawn_backend(app, backend) {
        eprintln!("[prometheus] {e}");
        backend.set(Status::Failed(e));
    }
}

/// How long a prestarted server waits for the page to ask for it before it is treated as unwanted (remote mode).
#[cfg(desktop)]
const PRESTART_GRACE: Duration = Duration::from_secs(30);

/// Marker meaning "the last launch used local mode", so the next launch can boot the server alongside the window.
fn local_mode_marker(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("last-mode-local"))
}

fn remember_local_mode(app: &tauri::AppHandle, local: bool) {
    let Some(marker) = local_mode_marker(app) else { return };
    let result = if local {
        marker.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|_| std::fs::write(&marker, b"1"))
    } else {
        match std::fs::remove_file(&marker) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    };
    if let Err(e) = result {
        eprintln!("[prometheus] could not update {}: {e}", marker.display());
    }
}

/// Boots the local server while the webview is still loading, instead of after the page has parsed and asked for it.
/// Only when the last launch was local; if the page never asks (it switched to remote), the server is stopped again.
#[cfg(desktop)]
fn prestart_backend(app: &tauri::AppHandle, backend: &Backend) {
    let guard = backend.lifecycle.lock().unwrap();
    if !local_mode_marker(app).is_some_and(|m| m.exists()) || !backend.claim_start() {
        return;
    }
    let spawned = spawn_backend(app, backend);
    drop(guard);
    if let Err(e) = spawned {
        // Not fatal: the page's own start_local_backend call retries and shows the error (or the setup screen).
        eprintln!("[prometheus] prestart failed: {e}");
        backend.set(Status::Failed(e));
        return;
    }
    let backend = backend.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PRESTART_GRACE);
        if !backend.requested.load(Ordering::SeqCst) {
            backend.stop();
            remember_local_mode(&app, false);
        }
    });
}

/// Local mode: spawns the bundled server on first use, then returns its port and one-time token.
#[tauri::command]
async fn start_local_backend(app: tauri::AppHandle, state: tauri::State<'_, Backend>) -> Result<Option<BackendInfo>, String> {
    if !local_supported() {
        return Ok(None);
    }
    let backend = state.inner().clone();
    backend.requested.store(true, Ordering::SeqCst);
    remember_local_mode(&app, true);
    {
        let _guard = backend.lifecycle.lock().unwrap();
        if backend.claim_start() {
            if let Err(e) = spawn_backend(&app, &backend) {
                eprintln!("[prometheus] {e}");
                backend.set(Status::Failed(e.clone()));
                return Err(e);
            }
        }
    }
    tauri::async_runtime::spawn_blocking(move || backend.wait(Duration::from_secs(90)))
        .await
        .map_err(|e| e.to_string())?
        .map(Some)
}

/// The page reports its resolved theme so the native window border matches it (Windows 11). Returns nothing: the system
/// draws the whole frame everywhere (a page built for an older shell reads the `null` as "no frame to draw").
#[tauri::command]
fn frame_theme<R: tauri::Runtime>(window: tauri::WebviewWindow<R>, dark: bool) {
    #[cfg(windows)]
    win_frame::set_theme(&window, dark);
    #[cfg(not(windows))]
    let _ = (window, dark);
}

/// Stops the bundled server so an installer can replace its files (Windows locks them while running).
#[tauri::command]
fn stop_local_backend(state: tauri::State<'_, Backend>) {
    state.stop();
}

/// Whether the local server is still running. The page asks this before it restarts the server: an HTTP check from the page
/// is a cross-origin request to 127.0.0.1 that the webview never lets it read, so it took a healthy server for dead.
#[tauri::command]
fn local_backend_alive(state: tauri::State<'_, Backend>) -> bool {
    state.alive()
}

/// Opens an http(s) link in the system's default browser; anything else is refused.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) || url.chars().any(|c| c.is_control() || c == ' ') {
        return Err("only http(s) links can be opened".into());
    }
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", &url]);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn relaunch_app(app: tauri::AppHandle, state: tauri::State<'_, Backend>) {
    state.stop();
    app.restart();
}

/// Whether this build can host a local server: desktop always, Android only when the APK carries a Node runtime.
#[tauri::command]
fn local_supported() -> bool {
    #[cfg(target_os = "android")]
    return android::runtime_present();
    #[cfg(not(target_os = "android"))]
    return cfg!(desktop);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the web view exists: bring the data kept under the old app identifier across to the new one.
    #[cfg(desktop)]
    legacy_id::run();
    let backend = Backend::new();
    let builder = tauri::Builder::default();
    // Single-instance must be registered first so a second launch just surfaces the hidden window.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(tray::TrayState::new())
        .on_window_event(tray::on_window_event)
        .setup(|app| {
            prestart_backend(app.handle(), app.state::<Backend>().inner());
            tray::init(app.handle())?;
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                win_frame::soften(&w);
            }
            // The page normally reveals the window within a few hundred ms; this only covers a page that never loads.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(5));
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || tray::reveal_main(&h));
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_local_backend,
            stop_local_backend,
            local_backend_alive,
            frame_theme,
            relaunch_app,
            updater_check_at,
            mirrors::github_sources,
            open_external,
            local_supported,
            runtimes::runtime_list,
            runtimes::runtime_install,
            runtimes::runtime_env,
            runtimes::runtime_install_msvc,
            runtimes::runtime_cancel,
            runtimes::runtime_uninstall,
            runtimes::apt_status,
            runtimes::apt_search,
            runtimes::apt_install,
            runtimes::apt_uninstall,
            runtimes::pm_status,
            runtimes::pm_install,
            runtimes::pm_uninstall,
            tray::open_chat_window,
            tray::set_close_to_tray,
            tray::show_main_window,
            tray::tray_menu_action,
            tray::tray_menu_close,
            tray::reveal_main_window,
            tray::open_session_in_main,
        ]);
    #[cfg(mobile)]
    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            start_local_backend,
            stop_local_backend,
            local_backend_alive,
            frame_theme,
            relaunch_app,
            local_supported,
            mirrors::github_sources,
            runtimes::runtime_list,
            runtimes::runtime_install,
            runtimes::runtime_env,
            runtimes::runtime_install_msvc,
            runtimes::runtime_cancel,
            runtimes::runtime_uninstall,
            runtimes::apt_status,
            runtimes::apt_search,
            runtimes::apt_install,
            runtimes::apt_uninstall,
            runtimes::pm_status,
            runtimes::pm_install,
            runtimes::pm_uninstall,
        ]);
    let app = builder
        .manage(backend.clone())
        .manage(runtimes::Installs::default())
        .build(tauri::generate_context!())
        .expect("failed to build Bambao desktop");

    app.run(move |_, event| {
        if let RunEvent::Exit = event {
            backend.stop();
        }
    });
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    /// A unique empty scratch directory; the caller removes it.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("prometheus-node-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn fake_node(dir: &std::path::Path) -> PathBuf {
        let p = dir.join(NODE_EXE);
        std::fs::write(&p, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }

    /// Windows has no executable bit, so only the directory case is universal there.
    #[test]
    fn skips_directories_and_non_executables() {
        let root = scratch("skip");
        // A directory named node is never a candidate, on any platform.
        std::fs::create_dir_all(root.join("dir").join(NODE_EXE)).unwrap();
        let mut tried = Vec::new();
        let path = std::env::join_paths([root.join("dir")]).unwrap();
        assert_eq!(find_node_in(Some(path), &mut tried), None, "a directory is not a runtime");
        assert_eq!(tried.len(), 1);

        // Unix additionally rejects a file without the exec bit.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let plain = root.join("plain");
            std::fs::create_dir_all(&plain).unwrap();
            let file = plain.join(NODE_EXE);
            std::fs::write(&file, "not executable").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
            let mut tried = Vec::new();
            let path = std::env::join_paths([plain]).unwrap();
            assert!(!is_executable(&file));
            assert_eq!(find_node_in(Some(path), &mut tried), None);
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_node_further_down_the_path() {
        let root = scratch("found");
        let (empty, real) = (root.join("empty"), root.join("real"));
        std::fs::create_dir_all(&empty).unwrap();
        std::fs::create_dir_all(&real).unwrap();
        let node = fake_node(&real);
        let mut tried = Vec::new();
        let path = std::env::join_paths([empty, real]).unwrap();
        assert_eq!(find_node_in(Some(path), &mut tried), Some(node));
        assert_eq!(tried.len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn node_versions_are_compared_by_major_and_minor() {
        assert_eq!(parse_node_version("v22.19.0\n"), Some((22, 19)));
        assert!(parse_node_version("v22.23.4").unwrap() >= MIN_NODE);
        assert!(parse_node_version("v20.18.1").unwrap() < MIN_NODE);
        assert!(parse_node_version("v22.9.0").unwrap() < MIN_NODE);
        assert_eq!(parse_node_version("not node"), None);
    }

    #[test]
    fn setup_errors_name_the_missing_runtimes() {
        let e = setup_needed(&["node", "pi-agent"]);
        assert!(e.starts_with("SETUP_NEEDED:node,pi-agent\n"), "{e}");
        assert!(setup_needed(&["pi-agent"]).starts_with("SETUP_NEEDED:pi-agent\n"));
    }

    #[test]
    fn missing_path_is_not_a_panic() {
        assert_eq!(find_node_in(None, &mut Vec::new()), None);
    }

    #[test]
    fn node_env_none_without_dirs() {
        assert!(node_env(Vec::new(), Vec::new()).is_empty());
    }

    #[test]
    fn node_env_prepends_dirs_to_the_inherited_path() {
        let dirs = vec![PathBuf::from("/opt/homebrew/bin")];
        let env = node_env(dirs, vec![PathBuf::from("/bundled/bin")]);
        let path = env.iter().find(|(k, _)| *k == "PATH").map(|(_, v)| v.clone());
        let path = path.expect("PATH is set");
        let first = std::env::split_paths(&path).next().unwrap();
        assert_eq!(first, PathBuf::from("/opt/homebrew/bin"));
        assert_eq!(std::env::split_paths(&path).last().unwrap(), PathBuf::from("/bundled/bin"));
    }
}
