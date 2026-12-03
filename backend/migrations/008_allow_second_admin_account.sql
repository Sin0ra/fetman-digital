-- Allow both approved administrators without introducing account roles.
ALTER TABLE developer_account
  DROP CONSTRAINT chk_developer_account_email;
