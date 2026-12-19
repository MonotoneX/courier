use anyhow::{Context, Result};
use keyring::Entry;

const SERVICE: &str = "dev.courier.mail";

pub fn set_secret(key: &str, value: &str) -> Result<()> {
    let entry = Entry::new(SERVICE, key).context("failed to open OS keyring entry")?;
    entry
        .set_password(value)
        .with_context(|| format!("failed to store secret '{key}' in OS keyring"))?;
    Ok(())
}

pub fn get_secret(key: &str) -> Result<Option<String>> {
    let entry = Entry::new(SERVICE, key).context("failed to open OS keyring entry")?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err).with_context(|| format!("failed to read secret '{key}' from OS keyring")),
    }
}

pub fn delete_secret(key: &str) -> Result<()> {
    let entry = Entry::new(SERVICE, key).context("failed to open OS keyring entry")?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err).with_context(|| format!("failed to delete secret '{key}' from OS keyring")),
    }
}

pub fn provider_client_id_key(provider: &str) -> String {
    format!("provider:{provider}:client_id")
}

pub fn provider_client_secret_key(provider: &str) -> String {
    format!("provider:{provider}:client_secret")
}

pub fn account_refresh_token_key(account_id: &str) -> String {
    format!("account:{account_id}:refresh_token")
}

pub fn account_password_key(account_id: &str) -> String {
    format!("account:{account_id}:password")
}
