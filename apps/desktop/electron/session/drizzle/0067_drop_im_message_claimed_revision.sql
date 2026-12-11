-- No reader ever used the account revision that first delivered a message (its notification claim): the column goes.
ALTER TABLE `im_messages` DROP COLUMN `claimed_revision`;
