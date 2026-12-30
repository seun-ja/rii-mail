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

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "requires an unlocked Linux Secret Service session"]
    fn linux_secret_service_round_trips_passwords() -> Result<(), crate::error::Error> {
        let service = format!(
            "com.seunaminu.riimail.secret-service-test.{}",
            uuid::Uuid::new_v4()
        );
        let account = "secret-service-validation@example.invalid";
        let password = uuid::Uuid::new_v4().to_string();
        let manager = PasswordManager::new(&service);

        manager.store_password(account, &password)?;
        let retrieved = manager.retrieve_password(account);
        manager.delete_password(account)?;

        assert_eq!(retrieved?, password);
        assert!(manager.retrieve_password(account).is_err());
        Ok(())
    }
}
