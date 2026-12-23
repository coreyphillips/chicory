import React, { useEffect, useRef, useState } from 'react';
import type { Buffer } from 'buffer';
import { Platform, StyleSheet, View } from 'react-native';
import Reanimated from 'react-native-reanimated';
import type {
  CreatedWallet,
  HostConfig,
  WalletRecord,
} from '@beignet/wallet-core';
import { RecoveryPhrase } from '../../components/RecoveryPhrase';
import { announce } from '../../design/announce';
import { copy } from '../../design/copy';
import { haptics } from '../../design/haptics';
import { riseIn, smooth } from '../../motion/presets';
import { seedSourceNetwork } from '../../embedded/seed';
import {
  DEFAULT_MAINNET_PRIMARY_URI,
  defaultProfile,
} from '../../services/networks';
import type { NetworkProfile } from '../../services/networks';
import type { WalletAdapter } from '../../services/wallet';
import {
  mobileFileBackupAvailable,
  pickBackupFileBytes,
} from '../../services/fullBackup';
import { downloadAndOpenWebDavSeedBackup } from '../../services/cloudBackup';
import {
  isPassphraseBackupArchive,
  openMobileBackup,
  openSeedBackup,
} from '../../embedded/fullBackup';
import type {
  MobileBackupPayload,
  SeedBackupPayload,
} from '../../embedded/fullBackup';
import { recoveryAdapterOf } from '../../services/recovery';
import { space } from '../../theme';
import { countWords, phraseBloom } from './motion';
import { PhraseBloom } from './PhraseBloom';
import {
  Action,
  Body,
  Field,
  Line,
  Link,
  NetworkChoice,
  Note,
  Section,
  Title,
  Toggle,
  testNetwork,
} from './ui';

type DeviceNetwork = 'mainnet' | 'regtest' | 'testnet';

const NETWORKS: readonly DeviceNetwork[] = ['mainnet', 'regtest', 'testnet'];

const words = copy.settings.create;

/**
 * A new wallet, or one restored from its phrase, in the Settings language
 * (REDESIGN.md rule 2): a setup surface, so its safety lines stay in words.
 *
 * Restoring lights a petal of the bloom for each word typed, and the restore
 * control wakes only at exactly 12 or 24. A wallet made here shows its new
 * phrase once, and only a held confirmation that it is written down opens it.
 */
export function CreateWalletScreen({
  client,
  profile,
  initialRestoring = false,
  onCreated,
  onBusy,
}: {
  client: WalletAdapter;
  profile?: NetworkProfile;
  /** Open straight into the recovery-phrase form. */
  initialRestoring?: boolean;
  onCreated: (wallet: WalletRecord) => Promise<void>;
  onBusy: (busy: boolean) => void;
}) {
  const [name, setName] = useState<string>(words.defaultName);
  const [network, setNetwork] = useState<DeviceNetwork>(
    profile?.network || 'mainnet',
  );
  const [primary, setPrimary] = useState(
    profile?.primaryUri ?? DEFAULT_MAINNET_PRIMARY_URI,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<CreatedWallet | null>(null);
  // Restoring means the owner already holds the phrase: it is typed in here,
  // sent once, and never shown back.
  const [restoring, setRestoring] = useState(initialRestoring);
  const [phrase, setPhrase] = useState('');
  // The wallet refused the typed phrase, until it is changed.
  const [refused, setRefused] = useState(false);
  const phraseWords = countWords(phrase);
  const phraseReady = phraseBloom(phraseWords).ready;
  const [config, setConfig] = useState<HostConfig | null>(null);
  const [restoreChannels, setRestoreChannels] = useState(true);
  const [useGuardians, setUseGuardians] = useState(false);
  const [guardians, setGuardians] = useState<[string, string, string]>([
    '',
    '',
    '',
  ]);
  const [fileRestore, setFileRestore] = useState(false);
  const [cloudRestoreMode, setCloudRestoreMode] = useState<'file' | 'webdav'>(
    'file',
  );
  const [cloudRestoreUrl, setCloudRestoreUrl] = useState('');
  const [cloudRestoreUser, setCloudRestoreUser] = useState('');
  const [cloudRestorePassword, setCloudRestorePassword] = useState('');
  const [pendingLegacyArchive, setPendingLegacyArchive] =
    useState<Buffer | null>(null);
  const [legacyPassphrase, setLegacyPassphrase] = useState('');
  const [fileRestoreChannels, setFileRestoreChannels] = useState(true);
  // Which existing wallet, if any, will supply this one's recovery phrase.
  // Creating a wallet on another network reuses the original seed, but the flow
  // said nothing about it, so it read as an entirely new wallet.
  const [seedSource, setSeedSource] = useState<DeviceNetwork | null>(null);
  const working = useRef(false);
  const autoApplyAvailable = config?.recoveryAutoApplyAvailable === true;
  const guardiansReady =
    !useGuardians || guardians.every(g => g.trim().length > 0);
  const setGuardianSlot = (index: 0 | 1 | 2, value: string) => {
    setGuardians(prev => {
      const next: [string, string, string] = [prev[0], prev[1], prev[2]];
      next[index] = value;
      return next;
    });
  };
  useEffect(() => {
    let active = true;
    seedSourceNetwork()
      .then(value => active && setSeedSource(value))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  // The wallet whose phrase a new one here would reuse, if any.
  const source =
    !restoring && seedSource && seedSource !== network ? seedSource : null;
  useEffect(() => {
    let active = true;
    client
      .getConfig()
      .then(value => {
        if (active) setConfig(value);
      })
      .catch(e => {
        if (active)
          setError(e instanceof Error ? e.message : words.unreadableConfig);
      });
    return () => {
      active = false;
    };
  }, [client]);
  useEffect(() => {
    onBusy(busy || !!created);
    return () => onBusy(false);
  }, [busy, created, onBusy]);
  function chooseNetwork(value: DeviceNetwork) {
    // A wallet of real money is a safety state (REDESIGN.md rule 4): turning
    // to mainnet is felt and read out at once, not only drawn in honey.
    if (!testNetwork(value) && testNetwork(network)) {
      haptics.warning();
      announce(words.mainnet, { assertive: true });
    }
    setNetwork(value);
    // One source for what a network starts with, so this form and the network
    // settings cannot disagree about a default.
    setPrimary(defaultProfile(value).primaryUri);
  }
  function typePhrase(value: string) {
    setPhrase(value);
    setRefused(false);
  }
  async function create() {
    if (working.current) {
      return;
    }
    working.current = true;
    setBusy(true);
    setError('');
    try {
      const wallet = await client.createWallet({
        name: name.trim(),
        network,
        primaryUri: primary.trim(),
        // The engine is already configured for this network's server. The
        // record keeps it so a later open knows where this wallet was reading
        // the chain from.
        ...(profile?.electrum.host.trim()
          ? { electrum: profile.electrum }
          : {}),
        ...(restoring
          ? {
              mnemonic: phrase,
              ...(useGuardians
                ? {
                    recoveryMode: 'quorum',
                    recoveryGuardians: guardians.map(g => g.trim()),
                  }
                : restoreChannels && autoApplyAvailable
                ? { recoveryAutoApply: true }
                : {}),
            }
          : {}),
      } as Parameters<WalletAdapter['createWallet']>[0]);
      if (restoring) {
        // The phrase came from the owner; there is nothing new to write down.
        setPhrase('');
        const record = { ...wallet };
        delete record.mnemonic;
        if (record.warnings?.length) setCreated(record);
        else await onCreated(record);
      } else if (wallet.mnemonic) {
        setCreated(wallet);
      } else {
        // A wallet that committed without returning a phrase still carries any
        // warning the engine raised; surface it rather than dropping it.
        if (wallet.warnings?.length) setCreated(wallet);
        else await onCreated(wallet);
      }
    } catch (e) {
      if (restoring) setRefused(true);
      setError(
        e instanceof Error
          ? e.message
          : restoring
          ? words.restoreFailed
          : words.createFailed,
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function applySeedBackup(
    payload: SeedBackupPayload,
    recoveryMnemonic: string,
  ) {
    const entry = payload.wallet;
    if (entry.network !== network) {
      throw new Error(
        `This backup is for ${entry.network}, not ${network}. Switch networks in Settings first.`,
      );
    }
    const hasQuorum =
      entry.recovery?.mode === 'quorum' &&
      ((Array.isArray(entry.recoveryGuardianEntries) &&
        entry.recoveryGuardianEntries.length === 3) ||
        (Array.isArray(entry.recovery.guardians) &&
          entry.recovery.guardians.length === 3));
    const guardianList =
      Array.isArray(entry.recoveryGuardianEntries) &&
      entry.recoveryGuardianEntries.length === 3
        ? entry.recoveryGuardianEntries
        : entry.recovery?.guardians;
    const primariesList = Array.isArray(entry.lfbw?.primaries)
      ? entry.lfbw.primaries.filter(
          p => typeof p?.uri === 'string' && p.uri.trim(),
        )
      : undefined;
    const primaryUri =
      primariesList?.[0]?.uri || entry.lfbw?.primaryUri || primary.trim();
    const wallet = await client.createWallet({
      name: entry.name || name.trim(),
      network,
      primaryUri,
      ...(primariesList && primariesList.length > 0
        ? { primaries: primariesList }
        : {}),
      ...(profile?.electrum.host.trim()
        ? { electrum: profile.electrum }
        : entry.electrum
        ? { electrum: entry.electrum }
        : {}),
      mnemonic: recoveryMnemonic,
      ...(hasQuorum && guardianList
        ? {
            recoveryMode: 'quorum',
            recoveryGuardians: guardianList,
          }
        : fileRestoreChannels && autoApplyAvailable
        ? { recoveryAutoApply: true }
        : {}),
    } as Parameters<WalletAdapter['createWallet']>[0]);
    if (!hasQuorum && entry.scb) {
      const recoveryAdapter = recoveryAdapterOf(client);
      if (recoveryAdapter?.restoreStaticChannelBackup) {
        await recoveryAdapter
          .restoreStaticChannelBackup(entry.scb)
          .catch(() => {});
      }
    }
    setPhrase('');
    setPendingLegacyArchive(null);
    setLegacyPassphrase('');
    setCloudRestorePassword('');
    const record = { ...wallet };
    delete record.mnemonic;
    haptics.success();
    if (record.warnings?.length) setCreated(record);
    else await onCreated(record);
  }
  async function applyOpenedBackup(payload: MobileBackupPayload) {
    const matching = payload.wallets.filter(w => w.record.network === network);
    if (matching.length === 0) {
      const networks = Array.from(
        new Set(payload.wallets.map(w => w.record.network)),
      ).join(', ');
      throw new Error(
        `This backup is for ${networks}, not ${network}. Switch networks in Settings first.`,
      );
    }
    const entry = matching[0];
    const hasQuorum =
      entry.record.recovery?.mode === 'quorum' &&
      ((Array.isArray(entry.recoveryGuardianEntries) &&
        entry.recoveryGuardianEntries.length === 3) ||
        (Array.isArray(entry.record.recovery.guardians) &&
          entry.record.recovery.guardians.length === 3));
    const guardianList =
      Array.isArray(entry.recoveryGuardianEntries) &&
      entry.recoveryGuardianEntries.length === 3
        ? entry.recoveryGuardianEntries
        : entry.record.recovery?.guardians;
    const primariesList = Array.isArray(entry.record.lfbw?.primaries)
      ? entry.record.lfbw.primaries.filter(p => typeof p?.uri === 'string' && p.uri.trim())
      : undefined;
    const primaryUri =
      primariesList?.[0]?.uri || entry.record.lfbw?.primaryUri || primary.trim();
    const wallet = await client.createWallet({
      name: entry.record.name || name.trim(),
      network,
      primaryUri,
      ...(primariesList && primariesList.length > 0
        ? { primaries: primariesList }
        : {}),
      ...(profile?.electrum.host.trim()
        ? { electrum: profile.electrum }
        : entry.record.electrum
        ? { electrum: entry.record.electrum }
        : {}),
      mnemonic: entry.mnemonic,
      ...(hasQuorum && guardianList
        ? {
            recoveryMode: 'quorum',
            recoveryGuardians: guardianList,
          }
        : fileRestoreChannels && autoApplyAvailable
        ? { recoveryAutoApply: true }
        : {}),
    } as Parameters<WalletAdapter['createWallet']>[0]);
    if (!hasQuorum && entry.scb) {
      const recoveryAdapter = recoveryAdapterOf(client);
      if (recoveryAdapter?.restoreStaticChannelBackup) {
        await recoveryAdapter
          .restoreStaticChannelBackup(entry.scb)
          .catch(() => {});
      }
    }
    setPendingLegacyArchive(null);
    setLegacyPassphrase('');
    setCloudRestorePassword('');
    const record = { ...wallet };
    delete record.mnemonic;
    if (matching.length > 1) {
      record.warnings = [
        ...(record.warnings ?? []),
        `This backup contained ${matching.length} ${network} wallets; restored "${entry.record.name || entry.id}".`,
      ];
    }
    haptics.success();
    if (record.warnings?.length) setCreated(record);
    else await onCreated(record);
  }
  async function restoreBackupFile() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      if (pendingLegacyArchive) {
        const opened = await openMobileBackup(
          pendingLegacyArchive,
          legacyPassphrase,
        );
        await applyOpenedBackup(opened);
        return;
      }
      if (cloudRestoreMode === 'webdav') {
        const opened = await downloadAndOpenWebDavSeedBackup({
          url: cloudRestoreUrl,
          username: cloudRestoreUser,
          password: cloudRestorePassword,
          mnemonic: phrase,
          network,
        });
        await applySeedBackup(opened, phrase);
        return;
      }
      const bytes = await pickBackupFileBytes();
      if (!bytes) return;
      if (isPassphraseBackupArchive(bytes)) {
        setPendingLegacyArchive(bytes);
        setLegacyPassphrase('');
        return;
      }
      const opened = openSeedBackup(bytes, phrase);
      await applySeedBackup(opened, phrase);
    } catch (e) {
      haptics.error();
      setError(
        e instanceof Error
          ? e.message
          : 'Could not restore from that backup.',
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function finishBackup() {
    if (!created || working.current) {
      return;
    }
    working.current = true;
    setBusy(true);
    try {
      const record = { ...created };
      delete record.mnemonic;
      delete record.warnings;
      await onCreated(record);
      setCreated(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : words.openFailed);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  const notices = (
    <>
      {created?.warnings?.map((warning, index) => (
        <Note key={index} tone="warning">
          {warning}
        </Note>
      ))}
      {error ? <Note tone="error">{error}</Note> : null}
    </>
  );
  if (created) {
    if (source)
      return (
        <View style={styles.stack}>
          <Title focus>{words.created}</Title>
          <Body>{words.sharedPhrase(network, source)}</Body>
          {notices}
          <Action
            label={words.openNetwork(network)}
            glyph="wallet"
            onPress={finishBackup}
            busy={busy}
          />
          <RecoveryPhrase initialPhrase={created.mnemonic} />
        </View>
      );
    // The honey section heads the sheet now, and a screen reader lands on
    // it: saving the phrase is the one thing left to do here.
    return (
      <View style={styles.stack}>
        {notices}
        {created.mnemonic ? (
          <RecoveryPhrase
            initialPhrase={created.mnemonic}
            onSaved={finishBackup}
            focus
          />
        ) : (
          <Action
            label={words.open}
            glyph="wallet"
            onPress={finishBackup}
            busy={busy}
            focus
          />
        )}
      </View>
    );
  }
  if (fileRestore) {
    const canRestoreBackup = pendingLegacyArchive
      ? [...legacyPassphrase.normalize('NFKC')].length >= 12
      : phraseReady &&
        (cloudRestoreMode === 'file' || cloudRestoreUrl.trim().length > 0);
    return (
      <View style={styles.stack}>
        <Title>Restore from cloud backup</Title>
        <Note tone="info" glyph="shield">
          {pendingLegacyArchive
            ? `That file is a passphrase-encrypted Desktop or Umbrel full backup. Enter its backup passphrase to restore onto ${network}.`
            : `Restoring onto ${network}. Enter your 12-word or 24-word recovery phrase and pick your encrypted .chicory cloud backup from Files (iCloud Drive, Google Drive, Nextcloud) or enter your WebDAV folder URL. No extra backup password is needed.`}
        </Note>
        {pendingLegacyArchive ? (
          <Section>
            <Field
              label="Backup passphrase"
              value={legacyPassphrase}
              onChangeText={setLegacyPassphrase}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
            />
          </Section>
        ) : (
          <>
            <PhraseBloom
              count={phraseWords}
              test={testNetwork(network)}
              wilted={refused}
            />
            <Field
              label={words.phrase}
              accessibilityHint={words.phraseHint}
              value={phrase}
              onChangeText={typePhrase}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              keyboardType={
                Platform.OS === 'android' ? 'visible-password' : 'default'
              }
              secureTextEntry={false}
              editable={!busy}
            />
            <Section>
              <Toggle
                label="Restore from Nextcloud / WebDAV URL instead of Files"
                accessibilityLabel="Switch between picking a local or cloud file and downloading from a WebDAV URL"
                value={cloudRestoreMode === 'webdav'}
                disabled={busy}
                onValueChange={next =>
                  setCloudRestoreMode(next ? 'webdav' : 'file')
                }
              />
              {cloudRestoreMode === 'webdav' ? (
                <>
                  <Field
                    label="Nextcloud or WebDAV folder URL"
                    value={cloudRestoreUrl}
                    onChangeText={setCloudRestoreUrl}
                    mono
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                    placeholder="https://cloud.example/remote.php/dav/files/user/Chicory/"
                  />
                  <Field
                    label="Username (optional)"
                    value={cloudRestoreUser}
                    onChangeText={setCloudRestoreUser}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                  />
                  <Field
                    label="App password (optional)"
                    value={cloudRestorePassword}
                    onChangeText={setCloudRestorePassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                  />
                </>
              ) : null}
              {autoApplyAvailable ? (
                <Toggle
                  label="Previous device is stopped (restore channels from primary node)"
                  accessibilityLabel="Confirm the previous device is stopped and ask the primary node for channel backups if Quorum Guardians are not configured"
                  value={fileRestoreChannels}
                  disabled={busy}
                  onValueChange={setFileRestoreChannels}
                />
              ) : null}
            </Section>
          </>
        )}
        {error ? <Note tone="error">{error}</Note> : null}
        <Action
          label={
            pendingLegacyArchive
              ? 'Unlock and restore backup'
              : cloudRestoreMode === 'webdav'
              ? 'Download and restore backup'
              : 'Choose cloud backup file'
          }
          glyph="restore"
          busy={busy}
          disabled={!canRestoreBackup}
          onPress={restoreBackupFile}
        />
        <Link
          label={
            pendingLegacyArchive
              ? 'Choose a different backup file'
              : words.toRestore
          }
          glyph="restore"
          disabled={busy}
          onPress={() => {
            if (pendingLegacyArchive) {
              setPendingLegacyArchive(null);
              setLegacyPassphrase('');
              setError('');
              return;
            }
            setFileRestore(false);
            setCloudRestorePassword('');
            setError('');
          }}
        />
      </View>
    );
  }
  const test = testNetwork(network);
  return (
    <View style={styles.stack}>
      <Title>{restoring ? words.restoreTitle : words.title}</Title>
      {restoring ? (
        <Reanimated.View
          key="restore"
          entering={riseIn()}
          layout={smooth()}
          style={styles.stack}
        >
          <Note tone="warning" glyph="bolt">
            {useGuardians
              ? 'With 3 Quorum Guardians, Chicory fences the old device and resumes spending and receiving on your existing channels without closing them.'
              : restoreChannels && autoApplyAvailable
              ? 'Chicory will ask your primary node for your encrypted channel backup to restore channel balances without force-closing, and detect Quorum Guardians automatically if configured. Make sure the previous device is stopped.'
              : words.restoreNote}
          </Note>
          <PhraseBloom count={phraseWords} test={test} wilted={refused} />
          <Field
            label={words.phrase}
            accessibilityHint={words.phraseHint}
            value={phrase}
            onChangeText={typePhrase}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            // Android's own suggestions would otherwise learn the words.
            keyboardType={
              Platform.OS === 'android' ? 'visible-password' : 'default'
            }
            secureTextEntry={false}
            editable={!busy}
          />
          {autoApplyAvailable && !useGuardians ? (
            <Section>
              <Toggle
                label="Previous device is stopped (restore channels from primary node)"
                accessibilityLabel="Confirm the previous device is stopped and ask the primary node for your encrypted channel backup on restore"
                value={restoreChannels}
                disabled={busy}
                onValueChange={setRestoreChannels}
              />
            </Section>
          ) : null}
          {useGuardians ? (
            <Section>
              {([0, 1, 2] as const).map(idx => (
                <Field
                  key={idx}
                  label={`Quorum guardian ${idx + 1}`}
                  value={guardians[idx]}
                  onChangeText={val => setGuardianSlot(idx, val)}
                  mono
                  multiline
                  autoCapitalize="none"
                  editable={!busy}
                  placeholder="64-hex-pubkey@https://... or bolt8://..."
                />
              ))}
            </Section>
          ) : null}
          {autoApplyAvailable ? (
            <Link
              label={
                useGuardians
                  ? 'Discover guardians automatically from primary node instead'
                  : 'Enter 3 Quorum Guardians manually'
              }
              disabled={busy}
              onPress={() => setUseGuardians(value => !value)}
            />
          ) : null}
        </Reanimated.View>
      ) : null}
      <Section>
        <Field
          label={words.name}
          value={name}
          onChangeText={setName}
          maxLength={60}
          editable={!busy}
        />
        {profile ? (
          <Line label={words.network} value={network} />
        ) : (
          <NetworkChoice
            options={NETWORKS}
            value={network}
            disabled={busy}
            onChange={chooseNetwork}
          />
        )}
        <Field
          label={words.primary}
          value={primary}
          onChangeText={setPrimary}
          multiline
          mono
          autoCapitalize="none"
          editable={!busy}
        />
        <Line
          label={words.server}
          value={
            config?.defaultElectrum
              ? `${config.defaultElectrum.host}:${config.defaultElectrum.port}`
              : words.deviceServer
          }
        />
      </Section>
      {/@iroh:/i.test(primary) ? (
        <Note>{copy.settings.primary.iroh}</Note>
      ) : null}
      {source ? <Note glyph="key">{words.reuses(source)}</Note> : null}
      {test ? (
        <Note glyph="flask">{words.testnet}</Note>
      ) : (
        <Note tone="warning">{words.mainnet}</Note>
      )}
      {error ? <Note tone="error">{error}</Note> : null}
      <Action
        label={restoring ? words.restore(network) : words.create(network)}
        glyph={restoring ? 'restore' : 'sprout'}
        busy={busy}
        disabled={
          !name.trim() ||
          !primary.trim() ||
          (restoring && (!phraseReady || !guardiansReady))
        }
        onPress={create}
      />
      {restoring && mobileFileBackupAvailable() ? (
        <Link
          label="Restore from cloud backup file or WebDAV"
          glyph="shield"
          disabled={busy}
          onPress={() => {
            setFileRestore(true);
            setRefused(false);
            setError('');
          }}
        />
      ) : null}
      <Link
        label={restoring ? words.toCreate : words.toRestore}
        glyph={restoring ? 'sprout' : 'restore'}
        disabled={busy}
        onPress={() => {
          setRestoring(!restoring);
          setPhrase('');
          setRefused(false);
          setError('');
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({ stack: { gap: space.lg } });
