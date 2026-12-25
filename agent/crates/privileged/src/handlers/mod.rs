//! One module per action. Handlers receive typed parameters and a
//! [`crate::command::CommandRunner`]; they build [`crate::command::CommandSpec`]s
//! and parse outputs. None of them formats a shell string.

pub mod accounts;
pub mod compose;
pub mod disk_health;
pub mod engines;
pub mod packages;
pub mod power;
pub mod processes;
pub mod ssh;
pub mod storage_usage;
pub mod system_info;
pub mod unit_config;
pub mod units;
