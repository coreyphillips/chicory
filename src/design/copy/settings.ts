import type { FundingHold } from '@beignet/wallet-core';
import { number } from '../../theme';
import { sats } from './shared';

/** What was cancelled: a deposit, a payment, or a transfer when nothing tells which. */
type Cancelled = FundingHold['cancelled']['kind'];

const keep = 'The money stays on hold. Keep this wallet and its backup.';

/**
 * Settings and the setup surfaces, which may keep short text on screen
 * (REDESIGN.md rule 2): Settings itself, the recovery phrase, the new wallet
 * sheet with restore entry, first-run network setup and diagnostics. Their
 * words are here whether they are shown or spoken, trimmed to what a person
 * needs to act, with every safety line kept whole.
 *
 * Phrases the suites look controls up by are kept verbatim, and a few that
 * another area also says (the picker's) are repeated here rather than shared.
 */
export const settings = {
  /** What a screen reader calls the Settings scene, and its title. */
  title: 'Settings',
  scanUmbrel: 'Scan Umbrel pairing code',
  resumeUmbrel: 'Open paired Umbrel wallet',
  /** The same with several paired, each by its wallet's name. */
  openUmbrel: (wallet: string) => `Open ${wallet}`,
  /** Said of a test network wherever one can be chosen. */
  testNetwork: (network: string) =>
    `${network} is a test network. Its coins have no value.`,

  /**
   * The card at the top of Settings: the wallet's name, its network and
   * whether its primary node answers. A screen reader hears it as one line.
   */
  card: {
    /** The card's first words to a screen reader. */
    summary: (name: string, network: string) => `${name}, ${network}.`,
    connected: 'Primary connected',
    connecting: 'Primary connecting',
    /** The card's status with several primaries: how many answer. */
    count: (connected: number, total: number) =>
      `${connected} of ${total} primaries connected`,
  },

  wallet: {
    heading: 'Wallet',
    /** A network is chosen but not yet switched to. */
    switchNote: (target: string) =>
      `${target} keeps its own balance and history. Same recovery phrase.`,
    switchTo: (target: string) => `Switch to ${target}`,
    servers: 'Network & servers',
    serversLabel: 'Change network or Bitcoin server',
    /** The row inside Network & servers that opens the server editor. */
    editServers: 'Edit servers',
  },

  /** The row that says what the wallet holds, and what it opens. */
  holds: {
    heading: 'This wallet holds',
    bitcoin: 'Bitcoin',
    unnamed: 'An unknown asset',
    /** Its value while the wallet switches between units. */
    switching: 'Switching',
    stopped: 'Switch needs attention',
    name: 'Name',
    ticker: 'Ticker',
    id: 'Asset ID',
    copyId: 'Copy asset ID',
    copied: 'Asset ID copied',
    /** What an asset is called is text that anybody can choose. */
    nameProvesNothing:
      'Anyone can use this name. The ID says which asset it is.',
    gives: 'Gives',
    gets: 'Gets',
    blocks: 'Blocks',
    blocksOf: (count: number, needed: number) => `${count} of ${needed}`,
    onChain: 'On chain, outside your channel',
    /** What a payment in an asset takes besides, and how many `more` it lasts. */
    along: (more: number | null) =>
      `Each payment you send also uses up a little of this wallet's bitcoin.${
        more === null
          ? ''
          : ` There is enough for ${
              more === 1 ? 'one' : `about ${number(more)}`
            } more.`
      }`,
    /** For good, under the row of a paired wallet that can hold an asset. */
    atRisk:
      "The money in this wallet's channel lives on your Umbrel's disk alone. If the disk is lost, or you uninstall Chicory there, restore Umbrel from a backup or move it, that money is lost: the recovery phrase does not bring it back. Take it out on your Umbrel first, and keep small amounts here.",
  },

  /**
   * The switch between bitcoin and an asset, under what the wallet holds, for
   * someone who has never heard of one. What a code or a phase means is said in
   * wallet-core's sentence, as it comes.
   */
  switching: {
    heading: 'Switch to',
    bitcoin: 'Bitcoin',
    /** What a tap on one of them does, and what it does not. */
    intro: 'Tap one to see its price. Nothing is switched yet.',
    see: (unit: string) => `See the price of ${unit}`,
    seeHint: 'Asks your primary node.',
    /**
     * What an asset in the list has besides what it is called there: its name,
     * which stands apart from the rest of the line, and its ID.
     */
    asset: (name: string | null, id: string | null) =>
      [name && `\u{2068}${name}\u{2069}`, id && `#${id}`]
        .filter(Boolean)
        .join(' \u{B7} '),
    assetSaid: (name: string | null, id: string | null) =>
      [name, id && `asset ${id}`].filter(Boolean).join(', '),
    asking: 'Asking your primary node what it offers.',
    askingPrice: 'Asking your primary node for its price.',
    /** Why there is no price yet, and what `askWithFee` does about it. */
    feeHigh: (fee: string) =>
      `The network fee of this switch is ${fee} now. That is more than a tenth of what it moves. You can wait until fees are lower, or ask for the price with this fee.`,
    askWithFee: 'Ask for the price with this fee',
    none: 'Your primary node offers no assets right now.',
    retry: 'Try again',
    gone: 'Your primary node no longer offers this asset. It may still take it back for bitcoin.',
    throughBitcoin: 'To hold another asset, switch to bitcoin first.',
    viewOnly: 'This phone needs spending permission on Umbrel to switch.',
    waiting: 'Waiting for Umbrel to answer. You can switch once it does.',

    gets: 'Gets about',
    fee: 'Network fee',
    /** It is in what the wallet gives, where that of a payment comes on top. */
    feeWithin: 'Network fee, already taken off',
    keeps: 'Stays as bitcoin',
    receives: 'Can receive after it',
    keepsNote:
      'What stays as bitcoin is still yours. Payments need some of it. The wallet does not show it while it holds an asset.',
    compare:
      'A name proves nothing, and another ID can look alike. Compare the whole ID with the one from its issuer.',
    setByPrimary:
      'Your primary node sets this price. Chicory cannot say whether it is a good one.',
    /** What of the fee the asset does not cover, on a switch to bitcoin. */
    feeFromBalance: (amount: string) =>
      `The asset does not cover the whole fee. The bitcoin in this wallet pays ${amount} of it.`,
    nothingBack:
      'You get nothing for this switch. It is still worth making: after it you can use this wallet in bitcoin again.',
    wait: 'The switch needs three blocks. That takes about half an hour, sometimes much longer. Until then you cannot send or receive. It goes on while Chicory is closed.',
    hold: (unit: string) => `Switch to ${unit}`,
    holdHint: 'Hold to switch.',
    /** What the hold says it commits, before its warnings. */
    said: (gives: string, gets: string, fee: string, within: boolean) =>
      `Gives ${gives}. Gets about ${gets}. Network fee ${fee}${
        within ? ', already taken off' : ''
      }.`,
    lasts: (seconds: number) => `This price runs out in ${seconds}s.`,
    over: 'This price has run out. It was not used.',
    again: 'Ask for a new price',
    notNow: 'Not now',

    nothing: (why: string) => `Nothing was switched. ${why}`,
    check: 'Check again',
    /** For how long a switch has waited for its Bitcoin server, once that is long. */
    waited: (time: string) => `It has been so for ${time}.`,
    serverThere: 'You set that server in Chicory on your Umbrel.',
    /** A channel that has to be closed, on a phone that cannot. */
    closeThere:
      'This phone cannot close the channel. Chicory on your Umbrel can.',
  },

  recovery: {
    heading: 'Recovery phrase',
    /** The heading while the phrase is still to be saved. */
    pending: 'Save your recovery phrase.',
    intro:
      'Write these words down in order and keep them somewhere private. Anyone with the phrase can take your funds.',
    reveal: 'Reveal recovery phrase',
    revealing: 'Waiting for confirmation',
    prompt: 'Confirm to reveal your recovery phrase',
    refused: 'The recovery phrase stays hidden until this is confirmed.',
    unavailable:
      'Recovery phrase is unavailable. Open your host dashboard to check backups.',
    unreadable: 'Could not read the phrase.',
    watchers:
      'Make sure nobody is looking over your shoulder or recording your screen.',
    channels:
      'Keep your wallet’s current channel state too. The recovery phrase alone does not restore active Lightning channels.',
    hide: 'Hide phrase',
    saved: 'I saved my recovery phrase',
    savedHint: 'Hold to confirm.',
    savedDone: 'Recovery phrase saved.',
    word: (position: number, word: string) => `${position}. ${word}`,
  },

  primary: {
    heading: 'Primary node',
    connected: 'Connected',
    connecting: 'Connecting',
    setup: 'Setup',
    /** No setup reported yet. */
    waiting: 'Waiting',
    /** Where the setup is, in words rather than the engine's own value. */
    setupPending: 'Setting up',
    setupReady: 'Ready',
    setupFailed: 'Failed',
    /** The Primary node row's value while setup has stopped short. */
    setupFailedValue: 'Setup failed',
    address: 'Node address',
    none: 'No primary configured',
    copy: 'Copy node address',
    copied: 'Node address copied',
    change: 'Change primary node',
    save: 'Save primary node',
    scan: 'Scan primary node QR',
    iroh: "Iroh is experimental and requires Native networking. Your primary node and its relay can see your phone's IP address. To keep it from them, use the node's onion address instead.",
    porch:
      "A Porch link reaches the node through a relay and requires Native networking. The relay can see your phone's IP address and when you connect, not what is sent. The node does not see your IP address.",
    fallback: 'Optional Tor fallback URI',
    fallbackHint:
      'Use the onion address for the same node key. Lightning falls back to Tor if Iroh is slow or unavailable.',
    cancel: 'Cancel',
    keeps:
      'Existing channels and funds stay. The new node is trusted for instant funding.',
    retry: 'Retry connection',
    saving: 'Saving your primary node…',
    reconnecting: 'Reconnecting…',
    updated: 'Primary node updated. Existing channels remain available.',
    notReconnected:
      'Primary node saved. Your wallet has not reconnected to it yet; existing channels remain available.',
    retried: 'Connection setup requested. Your wallet will update shortly.',
  },

  /**
   * A channel on hold after a cancelled transfer, or being checked for one, at
   * the head of Channel recovery: what waits, why, and what ends it. Only where
   * the wallet can close the channel by itself is the money said to come back.
   */
  hold: {
    /** The Channel recovery row's value. */
    value: {
      checking: 'Being checked',
      close: 'Action needed',
      none: 'On hold',
    },
    title: (several: boolean) =>
      several ? 'Channels on hold' : 'Channel on hold',
    checkingTitle: 'Channel being checked',
    why: (kind: Cancelled, several: boolean) =>
      `A ${kind} was cancelled before it confirmed, because its coins were spent elsewhere. ${
        several
          ? 'These channels had already taken it in, so the wallet put them on hold.'
          : 'This channel had already taken it in, so the wallet put the whole channel on hold.'
      }`,
    checking: (kind: Cancelled, confirmations?: number) =>
      `This channel takes no payments while a ${kind} is being checked. It will probably not confirm, because its coins were spent elsewhere. ${
        confirmations === undefined
          ? ''
          : `The other transaction has ${confirmations} of 6 confirmations. `
      }This is settled in about an hour. If the ${kind} is cancelled then, the channel goes on hold, and this page says what ends that.`,
    amount: 'On hold',
    checked: 'Being checked',
    /** `beside` an amount that is on hold. */
    cancelled: (kind: Cancelled, beside: boolean) =>
      `Cancelled ${kind}${beside ? ', not in this amount' : ''}`,
    unknown: 'Not known right now',
    /** Only some of several channels can be closed. */
    partly:
      'This is in more than one channel, and a force close gets back only a part of it.',
    /** The figure still counts what was cancelled; `amount` is how much, if known. */
    includes: (kind: Cancelled, amount: string | null) =>
      amount === null
        ? `This amount still includes the cancelled ${kind}. The wallet has no record of how much that was.`
        : `This amount still includes the cancelled ${kind} of ${amount}.`,
    /** Names one of several channels. */
    channel: (id: string) => `Channel ${id}`,
    exit: (kind: Cancelled) =>
      `Force close this channel to get the money in it back, less the network fees. Nothing has moved in it since the ${kind}, so the wallet can return to the state before it.`,
    exitEmpty:
      'None of your money is in this channel. Force close it to end the hold.',
    /** The estimated fees are at least as much as what is in it. */
    eaten:
      'The network fees would take all of the money in this channel. A force close only ends the hold.',
    fees: 'Estimated network fees',
    /** The engine can add a transaction that speeds the close up. */
    about: (amount: string) => `About ${amount}`,
    feesReading: 'Working it out…',
    time: 'Time',
    /** `blocks` is the wait the peer set for this channel, when it is told. */
    wait: (blocks: number | null, about: string) =>
      blocks === null
        ? 'About a day after the close confirms'
        : `${blocks} blocks after the close confirms (${about})`,
    /**
     * What a close does, beside the control that starts it. `floor` is the
     * least that moves into a channel, null when nothing comes back, and
     * `stays` that another channel on hold keeps it from doing so.
     */
    after: (floor: string | null, stays: boolean) =>
      floor === null
        ? 'This cannot be undone.'
        : `This cannot be undone. The money returns to this wallet by itself. ${
            stays
              ? 'It stays on chain while another channel is on hold.'
              : `With ${floor} or more, Chicory moves it into a channel again.`
          }`,
    button: 'Hold to force close the channel',
    buttonHint: 'This cannot be undone.',
    starting: 'Starting the force close…',
    started: (returns: boolean) =>
      returns
        ? 'Force close started. The money returns to this wallet about a day after the close confirms.'
        : 'Force close started.',
    refused:
      'The wallet did not close this channel. Nothing has changed. The reason is in Diagnostics.',
    uncertain:
      'It is not known yet whether the force close started. Look here again in a moment before you try once more.',
    /** Instead of either, once the channel has left the hold. */
    over: 'This channel is not on hold any more.',
    /** Why the wallet cannot close the channel by itself. */
    blocked: {
      'used-since': (kind: Cancelled) =>
        `The wallet cannot close this channel safely: payments went through it after the ${kind}, and the state from before them is no longer valid. ${keep}`,
      'not-kept': (kind: Cancelled) =>
        `The wallet cannot close this channel by itself: the ${kind} was taken in by an older version, which did not keep what a close needs. Your primary node may be able to help: it can close the channel from its side, or export the missing signature for this wallet’s engine.`,
      unproven: () =>
        `The wallet cannot close this channel yet: your primary node has not confirmed that this is its last state. Check again once it is connected. ${keep}`,
      'earlier-unconfirmed': () =>
        'The wallet cannot close this channel yet: another transfer in it has to confirm first. Check again after that.',
      other: () =>
        `The wallet cannot close this channel safely right now. ${keep}`,
    },
    /** A payment that was under way when the hold began. */
    waiting:
      'A payment that was under way in this channel stays open until the hold ends.',
    /** Shown on a paired Umbrel wallet where the phone cannot force close directly. */
    umbrelClose: 'Open Chicory on Umbrel to close this channel.',
  },

  /**
   * The Primary node row when the wallet ranks several primaries
   * (coreyphillips/beignet#1924): the list of nodes, each with how full it
   * is, the way to drag one up or down, to open one for its address and to
   * remove it, the fill target the list shares once there are two, and the
   * way to add another. The add form keeps the one-primary panel's control
   * names, which the suites look up.
   */
  primaries: {
    heading: 'Primary nodes',
    count: (connected: number, total: number) =>
      `${connected} of ${total} connected`,
    rank: (rank: number) => `Rank ${rank}`,
    /** The bolt beside the node the next receive goes to, and its words. */
    receiveTarget: 'Next receive goes here',
    /** What a full bar stands for, under a node's balance. */
    of: (amount: string) => `of ${amount}`,
    channelsLabel: 'Channels',
    channels: (count: number) =>
      count === 1 ? '1 channel' : `${count} channels`,
    noChannel: 'No channel yet',
    /** A screen reader's way to reorder, where a finger drags the grip. */
    moveUp: 'Move up',
    moveDown: 'Move down',
    showDetails: 'Shows the node address and more',
    hideDetails: 'Hides the node address',
    remove: 'Remove node',
    removeKeeps:
      'Its channels and funds stay in your wallet. New receives stop going to it.',
    confirmRemove: 'Remove this primary node',
    add: 'Add a primary node',
    addHint: 'The new node is ranked last. Drag it up to fill it sooner.',
    threshold: 'Fill target in sats',
    thresholdHint:
      'Receives fill each node to this amount, in rank order, before moving on to the next.',
    saveThreshold: 'Save fill target',
    retryAll: 'Retry connections',
    adding: 'Adding your primary node…',
    added: 'Primary node added.',
    addedNotConnected:
      'Primary node added. Your wallet has not connected to it yet.',
    removing: 'Removing the primary node…',
    removed: 'Primary node removed. Its channels and funds stay.',
    reordering: 'Saving the order…',
    reordered: 'Primary order saved.',
    savingThreshold: 'Saving the fill target…',
    thresholdSaved: 'Fill target saved.',
  },

  /** The group of what moves money out of this wallet, or this wallet away. */
  funds: { heading: 'Funds and exits' },

  /** The group of what helps read the wallet when something is wrong. */
  help: { heading: 'Help' },

  empty: {
    link: 'Empty wallet to an address',
    /** The row's value while a drain is under way. */
    underway: 'Emptying',
    /** The row's value while the wallet has not confirmed a drain started. */
    unknown: 'Status unknown',
    /** All there is to it while the wallet holds an asset. */
    switchFirst:
      'This sends bitcoin to an address, and this wallet holds an asset. Switch it to bitcoin first.',
    toHolds: 'See what this wallet holds',
    warning:
      'This closes your home channel and sends its balance and loose coins to one Bitcoin address. Your primary node must stay connected. Your next receive can open a new channel.',
    offline:
      'Your channel’s primary is offline. You can wait for it to reconnect or force close this channel. A force close costs more and delays your payment.',
    force: 'Force close channel',
    forceSend: 'Hold to force close',
    forceWarning: (blocks: number) =>
      `This cannot be undone. After the close confirms, wait at least ${blocks} blocks. Keep Chicory and its data until the payment confirms. Reopen the app to finish recovery.`,
    forceHold:
      'Force close this channel and send the recovered funds and reviewed coins to this address.',
    forceEstimate: 'Estimated arrival',
    forceWaiting:
      'Waiting for the force close to confirm. Keep this wallet and reopen Chicory to finish the payment.',
    forceLocked: (height: number) =>
      `The close confirmed. Chicory can claim your funds at block ${height}. Reopen the app then to send them to this address.`,
    forcePaying:
      'Channel funds recovered. Waiting for the payment to this address to confirm.',
    changed: 'The channel changed. Review again before sending.',
    address: 'Bitcoin address',
    addressOnly: 'Enter a Bitcoin address for this wallet network.',
    noAmount: 'Use an address without a requested amount to empty this wallet.',
    scan: 'Scan address QR',
    paste: 'Paste address',
    pasted: 'Address pasted.',
    clipboardEmpty: 'The clipboard is empty.',
    clipboardUnreadable: 'Could not read the clipboard.',
    copy: 'Copy Bitcoin address',
    copied: 'Bitcoin address copied',
    review: 'Review before sending',
    arrives: 'Arrives',
    fees: 'Estimated network fees',
    estimate:
      'The final closing fee may change. Coins received after this review stay in your wallet.',
    send: 'Send everything',
    hold: 'Hold to close your channel and send the reviewed balance.',
    /** What the hold says it commits, its amounts heard in sats. */
    said: (arrives: string, fees: string) =>
      `Arrives ${arrives}. Estimated network fees ${fees}.`,
    keep: 'Keep my channel',
    keeping: 'Keeping your channel',
    pending:
      'Your wallet is emptying to this address. Follow the single send in Activity while it confirms. Your next receive can open a new channel.',
    cancelling:
      'Cancelling. The wallet is confirming that your channel stays open.',
    uncertain:
      'The wallet has not confirmed whether emptying started. Follow Activity before trying another send.',
    /** Said assertively as an unknown start shows (REDESIGN.md rule 4). */
    uncertainAnnouncement:
      'Emptying status unknown. Do not send again until this is resolved.',
    completed: 'Wallet emptied. Your next receive can open a new channel.',
    cancelled: 'Emptying cancelled. Your channel stays open.',
    /** The amount carries its unit: `₿100`, `100 sats` or `0.000001 BTC`. */
    residual: (amount: string) =>
      `${amount} received later remain in your wallet.`,
    failed: 'Could not prepare the review.',
  },

  phone: {
    heading: 'This phone',
    require: (name: string) => `Require ${name}`,
    requireLabel: (name: string) => `Require ${name} to open this wallet`,
    noLock: 'No biometric or passcode lock is available on this device.',
    lockFailed: 'Could not change the lock.',
    haptics: 'Haptics',
    hapticsFailed: 'Could not save the haptics setting.',
    /** Settings > Payment alerts, on Android. */
    alerts: 'Payment alerts',
    alertsLabel: 'Notify me of payments that arrive just after I leave Chicory',
    alertsFailed: 'Could not save the payment alerts setting.',
    /** Settings > Auto-pay (REDESIGN.md rule 5). */
    autoPay: 'Auto-pay',
    autoPayLabel: 'Auto-pay scanned Lightning invoices',
    autoPayTap: 'Include tap-to-pay',
    autoPayTapLabel: 'Include tap-to-pay within the auto-pay limit',
    /** The slider under it while it is on. */
    autoPayLimit: 'Auto-pay limit',
    autoPayLimitHint:
      'Sets the share of your available balance you can spend per automatic payment, including fees.',
    autoPayShare: (share: number) => `${share}%`,
    /** Before the sats the share stands for today. */
    autoPayUpTo: 'Up to',
    /** In their place at 0%. */
    autoPayNothing: 'Every payment waits for your hold',
    autoPayNote:
      'Scanned Lightning invoices pay automatically up to this limit, including fees. Larger payments wait for your hold.',
    /** What a screen reader hears as the slider's value. */
    autoPaySpoken: (share: number, limitSats: number) =>
      share === 0
        ? '0%. Every payment waits for your hold.'
        : `${share}% of your balance, up to ${sats(limitSats)}`,
    autoPayFailed: 'Could not save the auto-pay setting.',
  },

  diagnostics: {
    heading: 'Diagnostics',
    hint: 'Shows what the wallet reports about itself.',
    errors: 'Recent errors',
    report: 'Wallet report',
    loading: 'Reading the wallet report',
    unreadable: 'Could not read diagnostics.',
    refresh: 'Refresh',
    copy: 'Copy',
    copied: 'Diagnostics copied',
  },

  erase: {
    link: 'Erase wallet from this phone',
    warning:
      "Deletes this wallet's keys, channel state and history from this phone, on every network. Without the recovery phrase and current channel state, funds are lost.",
    confirm: 'Erase wallet',
    prompt: 'Confirm to erase this wallet',
    unconfirmed: 'The wallet was not erased because this was not confirmed.',
    failed: 'Could not erase the wallet.',
    keep: 'Keep my wallet',
  },

  about: {
    app: (version: string) => `Chicory ${version}`,
    engine: (version: string) => `Engine ${version}`,
  },

  /** The saved wallets, for the picker. Only their names are shown. */
  picker: {
    choose: 'Choose your wallet.',
    empty: 'Create a wallet.',
    open: (name: string) => `Open ${name}`,
    openHint: 'Starts this wallet and opens it.',
    status: (network: string, status: string) => `${network}, ${status}`,
    create: 'Create a wallet',
    opening: 'Opening wallet…',
  },

  /** The new wallet sheet: create, restore, and the phrase to save. */
  create: {
    title: 'New wallet',
    restoreTitle: 'Restore a wallet',
    restoreNote:
      'A phrase restores keys and on-chain funds, not Lightning channel state.',
    phrase: 'Recovery phrase',
    phraseHint: '12 or 24 words, separated by spaces',
    words: 'Recovery phrase words',
    wordCount: (count: number) =>
      `${count} words so far. A phrase has 12 or 24.`,
    wordsReady: (count: number) => `${count} words.`,
    name: 'Wallet name',
    defaultName: 'Everyday wallet',
    network: 'Network',
    primary: 'Primary node',
    reuses: (source: string) =>
      `Uses the same recovery phrase as your ${source} wallet.`,
    mainnet:
      'This creates a real mainnet wallet. The primary node is trusted for instant funding.',
    testnet: 'Use a primary node on this test network.',
    server: 'Bitcoin server',
    deviceServer: 'Device setting',
    unreadableConfig: "Could not read this wallet's server settings.",
    create: (network: string) => `Create ${network} wallet`,
    restore: (network: string) => `Restore ${network} wallet`,
    toRestore: 'I already have a recovery phrase',
    toCreate: 'Create a new wallet instead',
    createFailed: 'Could not create the wallet.',
    restoreFailed: 'Could not restore the wallet.',
    openFailed: 'Could not open the wallet.',
    created: 'Wallet created.',
    sharedPhrase: (network: string, source: string) =>
      `Your ${network} wallet uses the same recovery phrase as your ${source} wallet. A phrase does not restore Lightning channel state.`,
    openNetwork: (network: string) => `Open ${network} wallet`,
    open: 'Open wallet',
  },

  /** The network editor, in Settings and at first run. */
  network: {
    title: 'Network settings',
    select: (network: string) => `Select ${network}`,
    reuses: (network: string, source: string) =>
      `A new ${network} wallet reuses the recovery phrase from your ${source} wallet. An existing ${network} wallet keeps its own phrase.`,
    server: 'Default Electrum server',
    serverHint: 'Server for this network',
    port: 'Default Electrum port',
    tls: 'TLS encryption',
    tlsLabel: 'Default Electrum TLS',
    primary: 'Default primary node',
    primaryHint: 'A node on this network',
    relay: 'Use a transport relay',
    relayLabel: 'Use transport relay',
    relayAddress: 'Relay address',
    relayToken: 'Relay token',
    save: 'Save network settings',
    use: (network: string) => `Use ${network}`,
    loading: 'Loading saved network settings…',
    failed: 'Could not change networks.',
  },
};
