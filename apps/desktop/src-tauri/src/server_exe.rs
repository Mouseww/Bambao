//! Windows: runs the local server as `bambao-server.exe` instead of `node.exe`. Coding agents and developers clean up with
//! `taskkill /IM node.exe`, which ends every node on the machine and used to take the app's own server along.

use std::fs;
use std::path::{Path, PathBuf};

pub const SERVER_EXE: &str = "bambao-server.exe";
/// The real node.exe is far larger; anything smaller is a version manager's shim, which picks its program by its own name.
const MIN_NODE_BYTES: u64 = 20 * 1024 * 1024;

/// `node` under the server's own name, inside `dir`. None when that cannot be had; the caller then runs `node` itself.
pub fn named_node(node: &Path, dir: &Path) -> Option<PathBuf> {
    named(node, dir, MIN_NODE_BYTES)
}

fn named(node: &Path, dir: &Path, min_bytes: u64) -> Option<PathBuf> {
    let source = fs::metadata(node).ok()?;
    if !source.is_file() || source.len() < min_bytes {
        return None;
    }
    let target = dir.join(SERVER_EXE);
    if let Ok(existing) = fs::metadata(&target) {
        if existing.len() == source.len() && existing.modified().ok()? == source.modified().ok()? {
            return Some(target);
        }
        // Removed, never written over: it may be a link to another node.exe, whose content would change with it.
        fs::remove_file(&target).ok()?;
    }
    fs::create_dir_all(dir).ok()?;
    // A link costs no disk space, but needs the same drive and rights on the file; a copy keeps the modification time too.
    fs::hard_link(node, &target).or_else(|_| fs::copy(node, &target).map(|_| ())).ok()?;
    Some(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_node_it_was_made_from() {
        let root = std::env::temp_dir().join(format!("bambao-server-exe-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let (old, new, dir) = (root.join("old.exe"), root.join("new.exe"), root.join("bin"));
        fs::write(&old, b"old node").unwrap();
        fs::write(&new, b"a newer node").unwrap();
        let target = named(&old, &dir, 1).unwrap();
        assert_eq!(target, dir.join(SERVER_EXE));
        assert_eq!(named(&old, &dir, 1), Some(target.clone()));
        assert_eq!(named(&new, &dir, 1), Some(target.clone()));
        assert_eq!(fs::read(&target).unwrap(), b"a newer node");
        assert_eq!(fs::read(&old).unwrap(), b"old node", "the earlier node must stay as it was");
        assert_eq!(named(&new, &dir, 1000), None, "a shim is left alone");
        assert_eq!(named(&root.join("missing.exe"), &dir, 1), None);
        let _ = fs::remove_dir_all(&root);
    }
}
