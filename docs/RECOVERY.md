# Recover your Chicory wallet

**Keep the original app and its data while you have an open Lightning channel or a pending payment.** If you uninstall Chicory, clear its data or erase the wallet, you can permanently lose the funds in those channels.

Check which wallet you have open in Settings.

- **Phone wallet.** The phone holds your keys and the latest state of each Lightning channel. Write down the words in **Settings > Recovery phrase** in order and keep them private. They restore your keys and on-chain funds. They cannot reconstruct an open channel. A Bitcoin deposit may already have moved into a channel even if you never made a Lightning payment.
- **Paired Umbrel wallet.** Your Umbrel holds its own keys and channels. If you replace the phone, pair the new one from Umbrel's **Settings > Paired phones**. Pairing leaves any existing phone funds on the original phone. Choose **Use wallet on this phone** there to check them before erasing anything.

## Before you change phones or uninstall Chicory

An ordinary update signed with the same key keeps your data. If you need to uninstall, use the original phone to move the funds first.

1. Open the phone wallet. Check the network and wait for pending payments and offline receive reservations to settle. For a cooperative close, keep the channel’s primary node connected. If it cannot reconnect, see [the offline procedure](#if-your-primary-node-goes-offline).
2. In **Settings > Funds and exits**, choose **Empty wallet to an address**. Enter a Bitcoin address you control in another wallet on the same network.
3. Choose **Review before sending**. Check the address, amount and estimated fees, then hold **Send everything**. Your phone and the primary agree to close the channel. The wallet also sends the on-chain coins included in the review.
4. Follow the send in **Activity** and check that the receiving wallet shows the confirmed funds. If the status is unknown, wait and check Activity before trying again. Coins received after the review stay in Chicory.
5. Check for any remaining balance, open channels or pending payments. Repeat for each network you used under **Settings > Network & servers**.

Empty wallet handles at most one active channel. If you have several, or the transfer cannot finish, keep the wallet intact. [Ask for help](https://github.com/coreyphillips/chicory/issues) with the app version, network and error message. Never share your recovery phrase, pairing code or wallet database.

## If your primary node goes offline

Keep the original phone wallet open with a working Bitcoin server. Check **Settings > Network & servers** and **Settings > Primary nodes**. If only the connection failed, try another address for the [same node key](ARCHITECTURE.md#the-default-primary-node). Adding another node does not move an existing channel. Once the original node reconnects, you can use **Empty wallet to an address**.

### Force close an eligible channel

The phone wallet can close one settled, funded channel without its primary. This option is new since [v0.7.28](https://github.com/coreyphillips/chicory/releases/tag/v0.7.28). That release has only the automatic recovery path described below.

**Wait for a cooperative close if you can.** A force close is irreversible. It adds fees, locks the channel funds for a delay measured in Bitcoin blocks and can take longer if transactions are slow to confirm. You need the original wallet data and a working connection to the Bitcoin network.

1. Open **Settings > Funds and exits > Empty wallet to an address**. Enter a Bitcoin address you control on the same network.
2. Check **Force close channel** and choose **Review before sending**. Check the full address, estimated arrival, network fees and block delay. The delay comes from this channel. A delay of 144 blocks, for example, is about a day on average **after the close confirms**. Fees and block times can change.
3. Choose **Keep my channel** to cancel before you commit. To proceed, use **Hold to force close**. A failed cooperative close never selects this option for you. If the primary reconnects before you commit, review the cooperative close again.
4. Follow **Empty wallet** in Settings and the send in **Activity**. Once the close confirms, Settings shows the block height when the funds can be claimed. Chicory claims the delayed output back into the phone wallet. After that claim confirms, Chicory sends those funds to the reviewed address. It sends any on-chain coins included in the review in a separate payment. Later deposits stay in Chicory.
5. **Keep the app and its data.** Blocks continue while the app is closed. Reopen and unlock the same wallet, connect it to the Bitcoin network and leave it open to sync, claim and send. Chicory resumes the saved transfer even if the primary stays offline. Do not start another send. Wait for **Wallet emptied** and verify all payments in the receiving wallet before erasing anything.

The checkbox appears only when the channel’s primary is disconnected and the engine can verify an eligible channel. If it is missing, let the phone sync and check for unconfirmed funding, a pending payment or splice, offline receive reservations or more than one channel. A stale or uncertain channel state can make broadcasting unsafe. Chicory refuses to force close in that case. Keep the wallet intact and [ask for help](https://github.com/coreyphillips/chicory/issues) if it stays blocked or a payment stalls.

### Automatic recovery

In [v0.7.28](https://github.com/coreyphillips/chicory/releases/tag/v0.7.28), the engine can attempt a force close if the channel stays in the reconnecting state for **more than 2,016 blocks** (roughly two weeks). It measures from the block where it first observes that state. The counter lives in memory. Restarting the engine resets that counter. This timeout is separate from the block delay after a close confirms. Restarting the app does not reset a confirmed close’s delay. A red connection indicator alone does not mean the countdown has started.

The engine can refuse to broadcast if it cannot establish that the channel data is current. If either side closes on-chain, keep the wallet open and connected so it can detect the close and claim eligible funds. Confirmations, time locks and fees affect when and how much you can spend. There is no guaranteed recovery date.

## If you lose the phone or its data

On a new installation, check the network in **Network settings** before you choose **Restore from recovery phrase**. Enter the words in order and let the wallet sync. Check the on-chain balance after it connects. If you have an older wallet with a different phrase on each network, use the matching phrase.

Chicory excludes the wallet database from phone backups. The app has no channel database import and does not [retrieve a channel backup from the primary](https://github.com/coreyphillips/chicory/issues/4) during phrase restore. Without the current channel data, you cannot initiate either kind of force close or resume a saved transfer from the phrase alone. A missing Lightning balance after a restore can mean a permanent loss.

## Where to verify this behavior

Chicory pins the [portable engine and wallet client](../package.json). The engine [checks the commitment and claim](https://github.com/coreyphillips/beignet-portable-engine/blob/13c43e67ccb9cfca588c361779b23170ab28eae4/portable/force-drain.ts) and [resumes the saved transfer](https://github.com/coreyphillips/beignet-portable-engine/blob/13c43e67ccb9cfca588c361779b23170ab28eae4/portable/drain.cjs). The [wallet client](https://github.com/coreyphillips/beignet-wallet-core/blob/d705164e3f2497c6cc901a83f9670951585a6b13/src/index.js) binds the review to the chosen channel. The [regtest scenarios](DEVELOPMENT.md#force-close-recovery-on-regtest) verify the payment across restarts.

Chicory [pins its engine revision](https://github.com/coreyphillips/chicory/blob/v0.7.28/package.json). For version 0.7.28, see the [cooperative close requirements](https://github.com/coreyphillips/beignet-portable-engine/blob/5f0ae226d8f375e4840f9a5823addfb0a639b0ca/portable/drain.cjs#L280-L368), [default timeout](https://github.com/coreyphillips/beignet-portable-engine/blob/5f0ae226d8f375e4840f9a5823addfb0a639b0ca/src/lightning/node/config.ts#L318), [automatic close conditions](https://github.com/coreyphillips/beignet-portable-engine/blob/5f0ae226d8f375e4840f9a5823addfb0a639b0ca/src/lightning/node/lightning-node.ts#L33858-L33968) and [on-chain claims](https://github.com/coreyphillips/beignet-portable-engine/blob/5f0ae226d8f375e4840f9a5823addfb0a639b0ca/src/lightning/chain/chain-monitor.ts#L883-L902).
