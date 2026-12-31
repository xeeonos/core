//! How far the installation is, shown three ways at once:
//! - in a terminal, a whiptail progress bar (`--gauge`) with the step and
//!   the percentage;
//! - for the graphical installer, the status file named by $XCTL_STATUS
//!   (`key=value` lines, as for the XeeonOS pages of Settings): phase, step,
//!   steps, percent, detail;
//! - otherwise (scripts, tests), one line per step and every 10%.

use std::io::Write;
use std::process::{Child, Command, Stdio};

use crate::ui;
use xctl_core::i18n::tr;

pub struct Progress {
    gauge: Option<Child>,
    /// A terminal is there to draw the progress bar on.
    terminal: bool,
    steps: u32,
    step: u32,
    phase: String,
    /// The text of the step, in English (for the graphical installer, which
    /// translates it itself, and for scripts).
    detail: String,
    /// The same text in the language of the moment, for the progress bar.
    shown: String,
    percent: u32,
    printed: u32,
}

impl Progress {
    pub fn new(steps: u32) -> Progress {
        Progress {
            gauge: None,
            terminal: ui::interactive(),
            steps,
            step: 0,
            phase: String::new(),
            detail: String::new(),
            shown: String::new(),
            percent: 0,
            printed: 0,
        }
    }

    /// The next step begins: `phase` for the app (download, verify,
    /// partitions, write, boot), `text` for people.
    pub fn step(&mut self, phase: &str, text: &str) {
        self.step_fill(phase, text, &[]);
    }

    /// A step whose text has values in it: `template` (e.g. "Checking the
    /// files of XeeonOS {version}...") is translated, then each `{key}` is
    /// replaced by its value.
    pub fn step_fill(&mut self, phase: &str, template: &str, values: &[(&str, &str)]) {
        self.step += 1;
        self.phase = phase.to_string();
        self.set_text(template, values);
        let text = self.detail.clone();
        self.percent = 0;
        self.printed = 0;
        if !self.terminal {
            println!("[{}/{}] {text}", self.step, self.steps);
        }
        self.show();
    }

    /// Take the progress bar off the screen while something else draws
    /// there (the download's own progress line, a question); the next step
    /// or percentage brings it back.
    pub fn pause(&mut self) {
        if let Some(mut child) = self.gauge.take() {
            drop(child.stdin.take());
            let _ = child.wait();
        }
    }

    fn open_gauge(&mut self) {
        if self.terminal && self.gauge.is_none() {
            let (title, starting) = (tr("Installing XeeonOS"), tr("Starting..."));
            self.gauge = Command::new("whiptail")
                .env("NEWT_COLORS", ui::COLORS)
                .args([
                    "--backtitle",
                    "XeeonOS",
                    "--title",
                    &title,
                    "--gauge",
                    &starting,
                    "8",
                    "76",
                    "0",
                ])
                .stdin(Stdio::piped())
                .spawn()
                .ok();
        }
    }

    /// What is happening inside the step.
    pub fn detail(&mut self, text: &str) {
        self.detail_fill(text, &[]);
    }

    /// What is happening inside the step, with values (as `step_fill`).
    pub fn detail_fill(&mut self, template: &str, values: &[(&str, &str)]) {
        self.set_text(template, values);
        let text = self.detail.clone();
        if !self.terminal {
            println!("      {text}");
        }
        self.show();
    }

    fn set_text(&mut self, template: &str, values: &[(&str, &str)]) {
        let fill = |t: String| {
            values
                .iter()
                .fold(t, |t, (key, value)| t.replace(&format!("{{{key}}}"), value))
        };
        self.detail = fill(template.to_string());
        self.shown = fill(tr(template));
    }

    /// How far the step is.
    pub fn percent(&mut self, p: u32) {
        let p = p.min(100);
        if p == self.percent {
            return;
        }
        self.percent = p;
        if !self.terminal && p >= self.printed + 10 {
            self.printed = p / 10 * 10;
            println!("      {p}%");
        }
        self.show();
    }

    /// The whole installation, as one percentage: the steps are equal parts.
    fn overall(&self) -> u32 {
        let steps = self.steps.max(1);
        ((self.step.saturating_sub(1)) * 100 + self.percent) / steps
    }

    fn show(&mut self) {
        self.open_gauge();
        let overall = self.overall();
        if let Some(child) = &mut self.gauge
            && let Some(stdin) = child.stdin.as_mut()
        {
            // The status file for the graphical installer stays in English.
            let step = tr("(step {step} of {steps})")
                .replace("{step}", &self.step.to_string())
                .replace("{steps}", &self.steps.to_string());
            let _ = write!(stdin, "XXX\n{overall}\n{} {step}\nXXX\n", self.shown);
            let _ = stdin.flush();
        }
        xctl_fetch::progress::install_status(
            &self.phase,
            self.step,
            self.steps,
            self.percent,
            overall,
            &self.detail,
        );
    }

    /// The end: close the progress bar; tell the app how it went.
    pub fn finish(mut self, error: Option<&str>) {
        if let Some(mut child) = self.gauge.take() {
            drop(child.stdin.take());
            let _ = child.wait();
        }
        match error {
            None => xctl_fetch::progress::install_status(
                "done",
                self.steps,
                self.steps,
                100,
                100,
                &self.detail,
            ),
            Some(e) => xctl_fetch::progress::install_status(
                "failed",
                self.step,
                self.steps,
                self.percent,
                self.overall(),
                e,
            ),
        }
    }
}

impl Drop for Progress {
    fn drop(&mut self) {
        if let Some(mut child) = self.gauge.take() {
            drop(child.stdin.take());
            let _ = child.wait();
        }
    }
}
