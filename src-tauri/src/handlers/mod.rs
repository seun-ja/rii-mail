pub(crate) mod configuration;
pub(crate) mod email;
mod events;
mod llm;
mod llm_connections;
mod login;
mod menu;
mod signature;

pub use configuration::{
    check_app_status, config_setup, enable_main_window_controls, finish_startup, open_main_window,
};
#[cfg(test)]
pub(crate) use configuration::{resolve_smtp_relay_url, smtp_relay_candidates};
pub use email::{
    fetch_email_by_uid, fetch_emails, get_email_attachment, refresh_emails_handler,
    save_email_attachment, search_emails, send_email, set_email_read,
};
pub use events::{
    inbox_email_populated, inbox_initial_email_populated, sent_email_populated,
    sent_initial_email_populated, spam_email_populated, spam_initial_email_populated,
};
use lettre::{message::MessageBuilder, Address};
pub use llm::{email_generator, is_llm_enabled, rater};
pub use llm_connections::{
    connect_chatgpt, connect_gemini, connect_ollama, ensure_chatgpt_agent_fresh,
    refresh_chatgpt_token_if_needed,
};
pub use login::login;
pub use menu::logout_with_state;
pub use signature::{get_signature, set_signature};

use crate::{
    config::Account,
    db::{self, Provider},
    error::Error,
};

pub(crate) fn provider_from_imap_server(imap_server: &str) -> Provider {
    if imap_server.to_ascii_lowercase().contains("yahoo") {
        db::Provider::Yahoo
    } else if imap_server.to_ascii_lowercase().contains("gmail") {
        db::Provider::Gmail
    } else if imap_server.to_ascii_lowercase().contains("outlook") {
        db::Provider::Outlook
    } else {
        db::Provider::CustomImapServer
    }
}

#[derive(Debug, Clone, PartialOrd, Ord, PartialEq, Eq, Hash)]
pub struct MailAddress {
    /// The name associated with the address.
    name: Option<String>,

    /// The email address itself.
    email: Address,
}

impl TryFrom<(Option<String>, String)> for MailAddress {
    type Error = Error;
    fn try_from(value: (Option<String>, String)) -> Result<Self, Self::Error> {
        let s = Self {
            name: value.0,
            email: value.1.parse()?,
        };

        Ok(s)
    }
}

impl TryFrom<Account> for MailAddress {
    type Error = Error;
    fn try_from(value: Account) -> Result<Self, Self::Error> {
        let s = Self {
            name: value.name,
            email: value.email.parse()?,
        };

        Ok(s)
    }
}

impl From<MailAddress> for lettre::message::Mailbox {
    fn from(value: MailAddress) -> Self {
        Self {
            name: value.name,
            email: value.email,
        }
    }
}

fn populate_to_address(
    builder: MessageBuilder,
    addresses: impl IntoIterator<Item = (Option<String>, String)>,
) -> Result<MessageBuilder, Error> {
    addresses.into_iter().try_fold(builder, |b, addr| {
        let mail_addr: crate::handlers::MailAddress = addr.try_into()?;
        Ok(b.to(mail_addr.into()))
    })
}

fn populate_cc_address(
    builder: MessageBuilder,
    addresses: impl IntoIterator<Item = (Option<String>, String)>,
) -> Result<MessageBuilder, Error> {
    addresses.into_iter().try_fold(builder, |b, addr| {
        let mail_addr: crate::handlers::MailAddress = addr.try_into()?;
        Ok(b.cc(mail_addr.into()))
    })
}

fn populate_bcc_address(
    builder: MessageBuilder,
    addresses: impl IntoIterator<Item = (Option<String>, String)>,
) -> Result<MessageBuilder, Error> {
    addresses.into_iter().try_fold(builder, |b, addr| {
        let mail_addr: crate::handlers::MailAddress = addr.try_into()?;
        Ok(b.bcc(mail_addr.into()))
    })
}
