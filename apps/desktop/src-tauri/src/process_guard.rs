//! Windows: keeps other programs from ending the local server. Coding agents clean up with `taskkill /F`, `Stop-Process` or "kill whatever
//! listens on this port", and one hit on the server cuts off every chat. A deny entry in the process's access list refuses that to
//! everything that runs with ordinary rights. The app is not affected: it ends the server through the handle it got when starting it, whose
//! rights were settled then. Programs run as administrator can still end it.
//!
//! What nobody else can end must not be left behind either: a server that hangs does not notice that the app is gone, and would keep its
//! files locked against an update. So Windows itself ends it together with the app.

use std::ffi::c_void;
use std::io;
use std::os::windows::io::AsRawHandle;
use std::process::Child;
use std::ptr::null_mut;
use std::sync::OnceLock;

const DACL_SECURITY_INFORMATION: u32 = 4;
const SDDL_REVISION_1: u32 = 1;
/// Deny (D) the right to terminate (0x1) to everyone (WD).
const DENY_TERMINATE: &str = "(D;;0x1;;;WD)";

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x2000;
/// What the server starts is not part of the job.
const JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK: u32 = 0x1000;

/// JOBOBJECT_EXTENDED_LIMIT_INFORMATION; only `limit_flags` is used.
#[repr(C)]
#[derive(Default)]
struct JobLimits {
    times: [i64; 2],
    limit_flags: u32,
    working_set: [usize; 2],
    active_processes: u32,
    affinity: usize,
    classes: [u32; 2],
    io: [u64; 6],
    memory: [usize; 4],
}

#[link(name = "advapi32")]
extern "system" {
    fn GetKernelObjectSecurity(handle: *mut c_void, info: u32, sd: *mut c_void, len: u32, needed: *mut u32) -> i32;
    fn SetKernelObjectSecurity(handle: *mut c_void, info: u32, sd: *mut c_void) -> i32;
    fn ConvertSecurityDescriptorToStringSecurityDescriptorW(sd: *mut c_void, revision: u32, info: u32, text: *mut *mut u16, len: *mut u32) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(text: *const u16, revision: u32, sd: *mut *mut c_void, len: *mut u32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn LocalFree(mem: *mut c_void) -> *mut c_void;
    fn CreateJobObjectW(attributes: *mut c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const c_void, len: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// The same access list with the deny entry in front, where Windows looks first. None for a list without entries.
fn with_deny(sddl: &str) -> Option<String> {
    let at = sddl.find('(')?;
    Some(format!("{}{DENY_TERMINATE}{}", &sddl[..at], &sddl[at..]))
}

/// Refuses other programs the right to end `child`. Processes it starts itself stay as they are.
pub fn protect(child: &Child) -> io::Result<()> {
    let handle = child.as_raw_handle() as *mut c_void;
    unsafe {
        let mut needed = 0u32;
        GetKernelObjectSecurity(handle, DACL_SECURITY_INFORMATION, null_mut(), 0, &mut needed);
        // u64 elements: a security descriptor has to be aligned.
        let mut current = vec![0u64; (needed as usize).div_ceil(8)];
        check(GetKernelObjectSecurity(handle, DACL_SECURITY_INFORMATION, current.as_mut_ptr().cast(), needed, &mut needed))?;

        let mut text: *mut u16 = null_mut();
        check(ConvertSecurityDescriptorToStringSecurityDescriptorW(current.as_mut_ptr().cast(), SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &mut text, null_mut()))?;
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        let sddl = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
        LocalFree(text.cast());

        let guarded = with_deny(&sddl).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "empty access list"))?;
        let wide: Vec<u16> = guarded.encode_utf16().chain(Some(0)).collect();
        let mut sd: *mut c_void = null_mut();
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(wide.as_ptr(), SDDL_REVISION_1, &mut sd, null_mut()))?;
        let set = check(SetKernelObjectSecurity(handle, DACL_SECURITY_INFORMATION, sd));
        LocalFree(sd);
        set
    }
}

/// A job that ends its processes when its last handle closes. As a number: a raw pointer cannot be kept in a static.
fn ending_job() -> io::Result<usize> {
    let limits = JobLimits { limit_flags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, ..Default::default() };
    unsafe {
        let job = CreateJobObjectW(null_mut(), null_mut());
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        check(SetInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, (&limits as *const JobLimits).cast(), std::mem::size_of::<JobLimits>() as u32))?;
        Ok(job as usize)
    }
}

/// Has Windows end `child` when this app is gone, however it went.
pub fn end_with_app(child: &Child) -> io::Result<()> {
    // Never closed by us: Windows closes it with the app, which is the point.
    static JOB: OnceLock<Option<usize>> = OnceLock::new();
    let job = JOB.get_or_init(|| ending_job().ok()).ok_or_else(|| io::Error::new(io::ErrorKind::Other, "no job object"))?;
    check(unsafe { AssignProcessToJobObject(job as *mut c_void, child.as_raw_handle() as *mut c_void) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    #[link(name = "kernel32")]
    extern "system" {
        fn CloseHandle(handle: *mut c_void) -> i32;
        fn IsProcessInJob(process: *mut c_void, job: *mut c_void, result: *mut i32) -> i32;
    }

    #[test]
    fn a_protected_server_ends_with_the_app_but_what_it_started_does_not() {
        let job = ending_job().unwrap() as *mut c_void;
        // The shell waits for a line first, so that it is in the job before it starts anything.
        let mut child = Command::new("cmd")
            .args(["/d", "/v:on", "/c", "set /p go= & ping -n 4 127.0.0.1 >nul & ping -n 60 127.0.0.1 >nul"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        check(unsafe { AssignProcessToJobObject(job, child.as_raw_handle() as *mut c_void) }).unwrap();
        protect(&child).unwrap();
        let mut inside = 0;
        check(unsafe { IsProcessInJob(child.as_raw_handle() as *mut c_void, job, &mut inside) }).unwrap();
        assert_ne!(inside, 0);
        std::io::Write::write_all(child.stdin.as_mut().unwrap(), b"go\r\n").unwrap();
        std::thread::sleep(Duration::from_millis(800));
        assert!(child.try_wait().unwrap().is_none());
        assert_eq!(processes_in(job), 1, "the ping it started is not in the job");

        unsafe { CloseHandle(job) };
        std::thread::sleep(Duration::from_millis(500));
        assert!(child.try_wait().unwrap().is_some());
    }

    fn processes_in(job: *mut c_void) -> u32 {
        #[link(name = "kernel32")]
        extern "system" {
            fn QueryInformationJobObject(job: *mut c_void, class: i32, info: *mut c_void, len: u32, needed: *mut u32) -> i32;
        }
        // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION: four times, then faults, total, active and terminated processes.
        let mut info = [0u32; 12];
        check(unsafe { QueryInformationJobObject(job, 1, info.as_mut_ptr().cast(), 48, null_mut()) }).unwrap();
        info[10]
    }

    #[test]
    fn the_deny_entry_goes_first() {
        assert_eq!(with_deny("D:(A;;GA;;;SY)").as_deref(), Some("D:(D;;0x1;;;WD)(A;;GA;;;SY)"));
        assert_eq!(with_deny("D:P(A;;GA;;;SY)").as_deref(), Some("D:P(D;;0x1;;;WD)(A;;GA;;;SY)"));
        assert_eq!(with_deny("D:"), None);
    }

    /// The parent must always be able to stop the server. That others cannot depends on the rights the test runs with, so it is not
    /// asserted: an administrator (every CI runner) may end any process.
    #[test]
    fn the_parent_can_still_end_it() {
        let mut child = Command::new("ping").args(["-n", "60", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap();
        protect(&child).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        child.kill().unwrap();
        assert!(!child.wait().unwrap().success());
    }
}
