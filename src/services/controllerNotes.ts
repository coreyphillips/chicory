import { isSQLCipher, open } from '@op-engineering/op-sqlite';
import { openPaymentNotes } from '../embedded/paymentNotes';
import { NativeSqliteDatabase } from '../embedded/sqlite';
import type { ControllerProfile } from './controllerSelection';
import { generateControllerKey } from './controllerTransport';
import type { PaymentNoteStore } from './paymentNotes';

export function newControllerNotes() {
  return {
    file: generateControllerKey()
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/[=]+$/, ''),
    key: generateControllerKey(),
  };
}

/** Only the pairing record contains the key. A controller never opens a phone wallet vault. */
export function controllerNotes(profile: ControllerProfile) {
  const vault = profile.notes;
  let database: NativeSqliteDatabase | undefined;
  let store: PaymentNoteStore | undefined;
  const name = 'chicory-controller-notes-' + vault?.file + '.sqlite';
  function close() {
    store = undefined;
    database?.close();
    database = undefined;
  }
  return {
    open: vault
      ? () => {
          if (store) return store;
          if (!isSQLCipher())
            throw new Error(
              'Encrypted storage for payment notes is unavailable.',
            );
          const native = open({ name, encryptionKey: vault.key });
          try {
            const cipher = native.executeSync('PRAGMA cipher_version').rows[0];
            if (!cipher || !Object.values(cipher)[0])
              throw new Error(
                'Encrypted storage for payment notes is unavailable.',
              );
            database = new NativeSqliteDatabase(native);
            store = openPaymentNotes(database);
            return store;
          } catch (error) {
            if (database) close();
            else native.close();
            throw error;
          }
        }
      : undefined,
    close,
    erase() {
      try {
        close();
        if (vault) open({ name, encryptionKey: vault.key }).delete();
      } catch {
        // Forgetting the pairing discards the sole decryption key even if the file cannot be removed.
      }
    },
  };
}
