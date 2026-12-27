//! Pieces shared by the XeeonOS apps (apps/assistant, apps/update-notifier).

/// The message of an xctl error, without its name in front: the last line
/// xctl wrote on its error output ("xctl: <message>"). None when it wrote
/// nothing (each app then shows its own words).
pub fn xctl_message(errors: &str) -> Option<String> {
    let msg = errors
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())?
        .trim()
        .trim_start_matches("xctl: ")
        .to_string();
    (!msg.is_empty()).then_some(msg)
}

/// What a technical version name is, for the name people read (the same
/// rule as xctl's version::display): `27.1-2T3` is a testing build of 27.1,
/// `27.1.1-1S25` the stable 27.1.1, `27.1-2D7` and `26.12.8-0D1`
/// development builds. A major, YY.0, reads YY: `27.0-1S25` is the stable
/// 27, `27.0-1T4` a testing build of 27 (its fixes keep the 0: 27.0.1).
/// Each app puts the words around it in its language.
#[derive(Debug, PartialEq, Eq)]
pub enum Readable<'a> {
    Testing(&'a str),
    Stable(&'a str),
    Development(&'a str),
    /// A name without a build code: shown as it is.
    Other(&'a str),
}

pub fn readable(version: &str) -> Readable<'_> {
    let Some((base, code)) = version.split_once('-') else {
        return Readable::Other(version);
    };
    let dots = base.matches('.').count();
    let numbers = base
        .split('.')
        .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    let cycle = code.trim_start_matches(|c: char| c.is_ascii_digit());
    let mut rest = cycle.chars();
    let (letter, count) = (rest.next(), rest.as_str());
    let coded =
        cycle.len() < code.len() && !count.is_empty() && count.bytes().all(|b| b.is_ascii_digit());
    let shown = short(base);
    match (numbers && coded, letter, dots) {
        (true, Some('T'), 1) => Readable::Testing(shown),
        (true, Some('S'), 1 | 2) => Readable::Stable(shown),
        (true, Some('D'), 1 | 2) => Readable::Development(shown),
        _ => Readable::Other(version),
    }
}

/// A major is read without its `.0`: `27.0` -> `27`; anything else as it is.
pub fn short(base: &str) -> &str {
    base.strip_suffix(".0")
        .filter(|b| !b.contains('.'))
        .unwrap_or(base)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readable_names() {
        assert_eq!(readable("27.1-2T3"), Readable::Testing("27.1"));
        assert_eq!(readable("27.1.1-1S25"), Readable::Stable("27.1.1"));
        assert_eq!(readable("27.1-2D7"), Readable::Development("27.1"));
        assert_eq!(readable("26.12.8-0D1"), Readable::Development("26.12.8"));
        assert_eq!(readable("26.12.7"), Readable::Other("26.12.7"));
        assert_eq!(readable("27.1.1-2T3"), Readable::Other("27.1.1-2T3"));
        assert_eq!(readable("27.1-T3"), Readable::Other("27.1-T3"));
        assert_eq!(readable("27.0-1S25"), Readable::Stable("27"));
        assert_eq!(readable("27.1-2S9"), Readable::Stable("27.1"));
        assert_eq!(readable("27.0.1-1S27"), Readable::Stable("27.0.1"));
        assert_eq!(readable("27.0-1T4"), Readable::Testing("27"));
        assert_eq!(readable("26.12.8-0S1"), Readable::Stable("26.12.8"));
    }

    #[test]
    fn last_line_without_name() {
        assert_eq!(
            xctl_message("Checking...\nxctl: no network\n\n").as_deref(),
            Some("no network")
        );
        assert_eq!(xctl_message("  \n"), None);
        assert_eq!(xctl_message(""), None);
    }
}
