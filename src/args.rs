//! Command-line flags.

/// The value after `flag`, e.g. `--level <path>`.
pub fn value(flag: &str) -> Option<String> {
    let mut args = std::env::args().skip_while(|a| a != flag);
    args.next()?;
    args.next()
}

pub fn has(flag: &str) -> bool {
    std::env::args().any(|a| a == flag)
}
