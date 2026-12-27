//! `xctl report`: everything needed to understand a problem, in one file to
//! attach to a bug report: versions, boot entries, disks, network, failed
//! services, disk health, kernel crashes and the logs of this boot and of
//! the previous one. Saved in the home folder of the user who asked, or
//! where `--output <folder or file>` says (a folder gets
//! `xeeonos-report-<date>.tar.zst` inside it).
//!
//! Nothing secret is collected (no passwords, keys or users' files); the
//! file is readable only by the administrator who asked for it: when xctl
//! runs through pkexec (Settings) or sudo, the file is given to that user.

use std::fs;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt, lchown};
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::util::{Result, err, need_root, output};

/// What goes into the report: (file name, program, arguments).
const PARTS: &[(&str, &str, &[&str])] = &[
    ("status.txt", "xctl", &["status"]),
    ("os-release.txt", "cat", &["/usr/lib/os-release"]),
    ("boot-entries.txt", "bootctl", &["list", "--no-pager"]),
    (
        "sysupdate.txt",
        "/usr/lib/systemd/systemd-sysupdate",
        &["list"],
    ),
    (
        "disks.txt",
        "lsblk",
        &[
            "--fs",
            "--output",
            "NAME,SIZE,TYPE,FSTYPE,LABEL,PARTTYPENAME,MOUNTPOINTS",
        ],
    ),
    ("space.txt", "df", &["--human-readable"]),
    (
        "failed-services.txt",
        "systemctl",
        &["--failed", "--no-pager"],
    ),
    ("network.txt", "nmcli", &["device", "status"]),
    ("firewall.txt", "xctl", &["firewall", "status"]),
    ("snapshots.txt", "xctl", &["snapshots"]),
    ("health.txt", "xctl", &["health"]),
    (
        "smart.txt",
        "sh",
        &[
            "-c",
            "for d in $(lsblk -dno NAME,TYPE | awk '$2 == \"disk\" && $1 !~ /^zram/ {print $1}'); do smartctl --all /dev/$d; done",
        ],
    ),
    // Saved by systemd-pstore from the firmware after a kernel crash.
    (
        "crashes.txt",
        "sh",
        &[
            "-c",
            "find /var/lib/systemd/pstore -type f -exec sh -c 'echo \"== $1\"; cat \"$1\"' _ {} \\; 2>/dev/null; true",
        ],
    ),
    ("hardware.txt", "lspci", &["-nn"]),
    (
        "kernel.txt",
        "journalctl",
        &["--dmesg", "--boot", "--no-pager"],
    ),
    (
        "journal-this-boot.txt",
        "journalctl",
        &["--boot", "--no-pager", "--priority=info"],
    ),
    (
        "journal-previous-boot.txt",
        "journalctl",
        &["--boot=-1", "--no-pager", "--priority=info"],
    ),
    ("packages.txt", "xctl", &["packages"]),
];

pub fn run_report(args: &[String]) -> Result<()> {
    let target: Option<&str> = match args {
        [] => None,
        [flag, path] if flag == "--output" => Some(path),
        [flag] if flag == "--output" => return Err(err("--output needs a folder or file")),
        [flag, _, extra, ..] if flag == "--output" => {
            return Err(err(format!("unknown option for report: {extra}")));
        }
        [arg, ..] => return Err(err(format!("unknown option for report: {arg}"))),
    };
    need_root("report")?;

    let date = output("date", &["+%Y-%m-%d_%H%M%S"])?;
    let name = format!("xeeonos-report-{}", date.trim());
    // Without --output: the home folder of the user who asked. A folder
    // gets the report inside it, with its usual name.
    let target = match target {
        Some(path) => PathBuf::from(path),
        None => home_of(asking_user().unwrap_or(0))?,
    };
    let archive: PathBuf = if target.is_dir() {
        target.join(format!("{name}.tar.zst"))
    } else {
        target
    };
    // Never write over a file (or through a link) already there.
    if archive.symlink_metadata().is_ok() {
        return Err(err(format!("{} already exists", archive.display())));
    }
    match archive.parent() {
        Some(parent) if parent.as_os_str().is_empty() || parent.is_dir() => {}
        _ => {
            return Err(err(format!("there is no folder for {}", archive.display())));
        }
    }

    // The parts are collected in a new folder only root can enter.
    let base = Path::new("/var/tmp");
    let dir = base.join(&name);
    fs::DirBuilder::new().mode(0o700).create(&dir)?;

    for (file, program, args) in PARTS {
        // A part that cannot be collected says why, instead of stopping the report.
        let text = match Command::new(program).args(*args).output() {
            Ok(out) => {
                let mut t = String::from_utf8_lossy(&out.stdout).into_owned();
                t.push_str(&String::from_utf8_lossy(&out.stderr));
                t
            }
            Err(e) => format!("cannot run {program}: {e}\n"),
        };
        fs::write(dir.join(file), text)?;
    }

    let ok = Command::new("tar")
        .arg("--zstd")
        .arg("--create")
        .arg("--file")
        .arg(&archive)
        .arg("--directory")
        .arg(base)
        .arg(&name)
        .status()
        .map_err(|e| err(format!("cannot run tar: {e}")))?
        .success();
    let _ = fs::remove_dir_all(&dir);
    if !ok {
        let _ = fs::remove_file(&archive);
        return Err(err("could not write the report"));
    }
    // Only the user who asked can read it (the logs can be personal).
    let _ = fs::set_permissions(&archive, fs::Permissions::from_mode(0o600));
    if let Some(uid) = asking_user() {
        let _ = lchown(&archive, Some(uid), None);
    }
    println!("Report written to {}", archive.display());
    println!("Attach it to the bug report. (No passwords, keys or personal files are in it.)");
    Ok(())
}

/// The user who asked through pkexec or sudo, if not root: the report is
/// theirs, so they can move it, attach it and open its folder.
fn asking_user() -> Option<u32> {
    ["PKEXEC_UID", "SUDO_UID"]
        .iter()
        .find_map(|var| std::env::var(var).ok()?.parse::<u32>().ok())
        .filter(|&uid| uid != 0)
}

/// The home folder of a user (as `getent passwd` knows it).
fn home_of(uid: u32) -> Result<PathBuf> {
    let line = output("getent", &["passwd", &uid.to_string()])?;
    line.trim()
        .split(':')
        .nth(5)
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            err(format!(
                "cannot find the home folder of user {uid}: use --output"
            ))
        })
}
