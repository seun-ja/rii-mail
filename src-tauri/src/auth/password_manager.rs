use crate::error::Error;

#[derive(Clone, Debug)]
pub struct PasswordManager(String);

impl PasswordManager {
    pub fn new(service_name: &str) -> Self {
        PasswordManager(service_name.to_string())
    }

    fn service_name(&self) -> &str {
        &self.0
    }

    fn canonical_account(account: &str) -> String {
        account.to_ascii_lowercase()
    }

    pub fn store_password(&self, account: &str, password: &str) -> Result<(), Error> {
        let account = Self::canonical_account(account);
        let entry = keyring::Entry::new(self.service_name(), &account)?;
        entry.set_password(password)?;

        Ok(())
    }

    pub fn retrieve_password(&self, account: &str) -> Result<String, Error> {
        let account = Self::canonical_account(account);
        let entry = keyring::Entry::new(self.service_name(), &account)?;
        let password = entry.get_password()?;
        tracing::debug!("Stored password retrieved");

        Ok(password)
    }

    pub fn delete_password(&self, account: &str) -> Result<(), Error> {
        let account = Self::canonical_account(account);
        let entry = keyring::Entry::new(self.service_name(), &account)?;
        entry.delete_credential()?;

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::PasswordManager;

    #[test]
    fn canonical_account_uses_lowercase_ascii_email() {
        assert_eq!(
            PasswordManager::canonical_account("Seun.Aminu@EXAMPLE.COM"),
            "seun.aminu@example.com"
        );
    }
}
