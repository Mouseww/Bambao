//! What the app needs to look after the local server by itself: whether it still answers, and how long to wait before starting it again.
//! The page used to do this, but its timers nearly stop while the window sits in the tray, and it is gone when the page is.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

/// How often the server's process is looked at.
pub const CHECK_EVERY: Duration = Duration::from_millis(500);
/// How often it is asked for an answer.
pub const PROBE_EVERY: Duration = Duration::from_secs(10);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// Unanswered probes in a row before the server counts as stuck: two minutes at least. Heavy work can hold it up for seconds, and a
/// restart ends every running task, so this must never hit a server that is only busy.
const STUCK_AFTER: u32 = 12;
/// A server that lived shorter than this did not really come up.
const SHORT_LIFE: Duration = Duration::from_secs(30);

/// Whether the server at this local port says anything at all.
pub fn answers(port: u16) -> bool {
    let ask = || -> std::io::Result<usize> {
        let mut s = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), PROBE_TIMEOUT)?;
        s.set_read_timeout(Some(PROBE_TIMEOUT))?;
        s.set_write_timeout(Some(PROBE_TIMEOUT))?;
        s.write_all(format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes())?;
        s.read(&mut [0u8; 64])
    };
    ask().is_ok_and(|n| n > 0)
}

/// Judges the probes of one server.
#[derive(Default)]
pub struct Pulse {
    answered: bool,
    missed: u32,
}

impl Pulse {
    /// Takes the next result; true once the server is stuck. One that never answered is left alone: then something on this machine
    /// (a firewall, a proxy) keeps the app from asking, and restarting would not help.
    pub fn stuck(&mut self, answer: bool) -> bool {
        self.answered |= answer;
        self.missed = if answer { 0 } else { self.missed + 1 };
        self.answered && self.missed >= STUCK_AFTER
    }
}

/// Short lives in a row after one more server that ran for `lived`.
pub fn short_lives(before: u32, lived: Duration) -> u32 {
    if lived < SHORT_LIFE {
        before + 1
    } else {
        0
    }
}

/// How long to wait before the next start: at once after a server that ran well, longer and longer for one that keeps dying.
pub fn restart_delay(short_lives: u32) -> Duration {
    Duration::from_secs(u64::from(short_lives.min(15)) * 2)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn asks_the_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let n = s.read(&mut [0u8; 256]).unwrap();
            s.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
            n
        });
        assert!(answers(port));
        assert!(server.join().unwrap() > 0);
        assert!(!answers(port), "nobody listens any more");
    }

    #[test]
    fn a_server_that_accepts_but_says_nothing_does_not_answer() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(!answers(listener.local_addr().unwrap().port()));
    }

    #[test]
    fn stuck_only_after_a_long_silence_of_a_server_that_did_answer() {
        let mut never = Pulse::default();
        assert!((0..100).all(|_| !never.stuck(false)));

        let mut pulse = Pulse::default();
        assert!(!pulse.stuck(true));
        assert!((1..STUCK_AFTER).all(|_| !pulse.stuck(false)));
        assert!(!pulse.stuck(true), "an answer starts the count over");
        assert!((1..STUCK_AFTER).all(|_| !pulse.stuck(false)));
        assert!(pulse.stuck(false));
    }

    #[test]
    fn waits_longer_for_a_server_that_keeps_dying() {
        assert_eq!(restart_delay(short_lives(0, Duration::from_secs(3600))), Duration::ZERO);
        let twice = short_lives(short_lives(0, Duration::from_secs(1)), Duration::from_secs(1));
        assert_eq!(restart_delay(twice), Duration::from_secs(4));
        assert_eq!(restart_delay(1000), Duration::from_secs(30));
        assert_eq!(short_lives(twice, Duration::from_secs(60)), 0);
    }
}
