import React from 'react';
import { Pressable, View } from 'react-native';
import type { Conversion } from '@beignet/wallet-core';
import { copy } from '../../design/copy';
import { haptics } from '../../design/haptics';
import { Vessel } from '../../glyphs/Vessel';
import { Whisper } from '../../glyphs/Whisper';
import { isStopped } from '../../holding';
import { usePaneActive } from '../../stage/panes/Pane';
import { space } from '../../theme';
import { switchVisual } from './visual';

/**
 * The pill under the balance while the wallet switches between units: the slow
 * meter of a splice (`switchVisual`), with all of the balance in it. It says
 * how the switch stands, in wallet-core's words, held or to a screen reader,
 * and a tap leads to it in Settings. It tells no amount, so there is none to
 * hide with the balance.
 *
 * It is drawn from the snapshot alone, so a switch shows after a relaunch, and
 * one that another phone started shows as this phone's own does.
 */
export function SwitchVessel({
  conversion,
  stale,
  test,
  onOpen,
}: {
  conversion: Conversion;
  stale: boolean;
  test: boolean;
  /** Opens it in Settings; absent while out of use. */
  onOpen?: () => void;
}) {
  const live = usePaneActive();
  const { switching, stopped } = copy.settings.holds;
  return (
    <Whisper label={conversion.message}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isStopped(conversion) ? stopped : switching}
        accessibilityValue={{ text: conversion.message }}
        accessibilityHint={copy.home.opensSettings}
        hitSlop={REACH}
        onPress={
          live && onOpen
            ? () => {
                haptics.tick();
                onOpen();
              }
            : undefined
        }
      >
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Vessel
            availableSats={0}
            pendingSats={0}
            unit="sats"
            masked
            look={switchVisual(conversion)}
            stale={stale}
            test={test}
          />
        </View>
      </Pressable>
    </Whisper>
  );
}

/** The pill is 8pt tall, so what takes the tap reaches 48pt around it. */
const REACH = { top: space.lg, bottom: space.lg };
