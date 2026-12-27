import React, { useContext } from 'react';
import { WalletLocationContext } from '../components/WalletLocationContext';
import { StyleSheet, View } from 'react-native';
import { copy } from '../design/copy';
import { Action, Note, Section, Title } from '../scenes/settings/ui';
import { space } from '../theme';
import { NetworkSettings } from './NetworkSettings';
import type { DeviceSettings } from '../embedded/client';

/**
 * First-run network setup, a settings-class surface (REDESIGN.md rule 2): the
 * servers the wallet on this phone will use, in the Settings language, with
 * the reason the last open failed above them.
 *
 * Welcome draws it inside a setup panel, which carries the copy guard's
 * Settings marker, so its own root does not carry a second one.
 */
export function DeviceSetup({
  busy,
  error,
  onOpen,
}: {
  busy: boolean;
  error: string;
  onOpen: (settings: DeviceSettings) => Promise<void>;
}) {
  const location = useContext(WalletLocationContext);
  return (
    <View style={styles.root}>
      <Title>{copy.settings.network.title}</Title>
      {error ? <Note tone="error">{error}</Note> : null}
      {location?.pairings?.map(({ scope, label, open }) => (
        <Action
          key={scope}
          label={label}
          glyph="wallet"
          tone="quiet"
          disabled={busy}
          onPress={open}
        />
      ))}
      {location && (
        <Action
          label={copy.settings.scanUmbrel}
          glyph="qr"
          tone="quiet"
          disabled={busy}
          onPress={location.choose}
        />
      )}
      <Section>
        <NetworkSettings busy={busy} onApply={onOpen} />
      </Section>
    </View>
  );
}

const styles = StyleSheet.create({ root: { gap: space.lg } });
