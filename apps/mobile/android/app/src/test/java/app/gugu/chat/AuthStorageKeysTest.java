package app.gugu.chat;

import org.junit.Test;
import static org.junit.Assert.*;

public class AuthStorageKeysTest {
    @Test public void sessionCannotBeRemovedByTheTemporaryStorageApi() {
        assertTrue(AuthStorageKeys.isAllowed("sb-main"));
        assertFalse(AuthStorageKeys.isTemporary("sb-main"));
    }
    @Test public void verifierAndAttemptCanBeReadWrittenAndRemoved() {
        for (String key : new String[] { "sb-main-code-verifier", "sb-main-oauth-pending" }) {
            assertTrue(AuthStorageKeys.isAllowed(key));
            assertTrue(AuthStorageKeys.isTemporary(key));
        }
    }
    @Test public void aKeptSignInIsOneExactKeyPerAccount() {
        String key = "sb-signin-5daf70b9-a0c9-462e-9af4-708b880cd2be";
        assertTrue(AuthStorageKeys.isAllowed(key));
        assertTrue(AuthStorageKeys.isRemovable(key));
        assertFalse(AuthStorageKeys.isTemporary(key));
        for (String other : new String[] { "sb-signin-", "sb-signin-main", key + "-extra", "x" + key }) assertFalse(AuthStorageKeys.isAllowed(other));
        assertFalse(AuthStorageKeys.isRemovable("sb-main"));
    }
    @Test public void unknownAndPrefixMatchingKeysAreRejected() {
        for (String key : new String[] { null, "", "other", "sb-main-code-verifier-extra", "sb-main-oauth-pending-extra", "SB-MAIN", " sb-main" }) {
            assertFalse(AuthStorageKeys.isAllowed(key));
            assertFalse(AuthStorageKeys.isTemporary(key));
        }
    }
}
