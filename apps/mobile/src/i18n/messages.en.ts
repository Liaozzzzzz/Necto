/**
 * English resource bundle, structured as i18next namespaces.
 *
 * Keys inside a namespace are flat (keySeparator is disabled) and may
 * contain dots. Plural forms use the standard i18next `_one` / `_other`
 * suffixes.
 */
export const enResources: Record<string, Record<string, string>> = {
  common: {
    'about-necto': 'About Necto',
    allow: 'Allow',
    'appearance-language': 'Appearance & language',
    back: 'Back',
    'back-to-content': 'Back to content',
    'back-to-clipboard': 'Back to clipboard',
    'background-operation': 'Background operation',
    cancel: 'Cancel',
    save: 'Save',
    saving: 'Saving…',
    clipboard: 'Clipboard',
    'clipboard-clipboard': 'CLIPBOARD · Clipboard',
    'clipboard-content': 'Clipboard content',
    close: 'Close',
    color: 'Color',
    'confirm-delete': 'Confirm delete',
    confirm: 'Confirm',
    connected: 'Connected',
    connecting: 'Connecting',
    content: 'Content',
    'content-content': 'CONTENT · Content',
    'content-to-send': 'Content to send',
    'content-types': 'Content types',
    copy: 'Copy',
    'copy-this-entry-to-the-clipboard': 'Copy this entry to the clipboard',
    copying: 'Copying…',
    'current-clipboard-content-synced': 'Current clipboard content synced.',
    delete: 'Delete',
    'delete-this-record': 'Delete this record',
    'delete-this-record-2': 'Delete this record?',
    deleting: 'Deleting…',
    html: 'HTML',
    details: 'Details',
    device: 'Device {0}',
    'device-id': 'Device ID',
    'more-info': 'More info',
    devices: 'Devices',
    empty: '(empty)',
    'expired-generate-a-new-one': 'Expired. Generate a new one',
    'expires-in': 'Expires in {0}:{1}',
    files: 'Files',
    'files-clipboard': 'Files & clipboard',
    'files-files': 'FILES · Files',
    generating: 'Generating…',
    'html-clipboard': 'HTML clipboard',
    images: 'Images',
    'it-will-be-removed-from-this-devices-clipboard-history-and-cant':
      "It will be removed from this device's clipboard history and can't be recovered.",
    link: 'Link',
    'may-sleep': 'May sleep',
    'new-device-is-pairing-check-the-6-digit-verification-code':
      'New device “{0}” is pairing. Check the 6-digit verification code.',
    'no-limit': 'No limit',
    'notification-sync': 'Notification sync',
    off: 'Off',
    offline: 'Offline',
    on: 'On',
    online: 'Online',
    overview: 'Overview',
    pair: 'Pair',
    pairing: 'Pairing…',
    'pause-sync': 'Pause sync',
    paused: 'Paused',
    pausing: 'Pausing…',
    'phone-notifications-sync-encrypted-to-other-devices': 'Phone notifications sync encrypted to other devices',
    pin: 'Pin',
    'pin-this-record': 'Pin this record',
    pine: 'First Light',
    pinned: 'Pinned',
    'png-image': 'PNG image',
    processing: 'Processing…',
    'resume-sync': 'Resume sync',
    resuming: 'Resuming…',
    'rich-text': 'Rich text',
    'rtf-clipboard': 'RTF clipboard',
    scan: 'Scan',
    'scan-again': 'Scan again',
    scanning: 'Scanning…',
    send: 'Send',
    server: 'Server',
    share: 'Share',
    'server-remote-access': 'Server remote access',
    settings: 'Settings',
    'simplified-chinese': 'Simplified Chinese',
    size: 'Size',
    'sync-lan': 'Sync & LAN',
    'sync-paused': 'Sync paused',
    'sync-permissions': 'Sync permissions',
    'system-sleep-may-delay-incoming-messages': 'System sleep may delay incoming messages',
    text: 'Text',
    'text-2': 'Text',
    'the-scanned-content-is-not-a-valid-necto-pairing-code': 'The scanned content is not a valid Necto pairing code.',
    'sensitive-content-saved-locally':
      "This content was identified as sensitive, so it's saved only in local history and hasn't been sent. You can confirm sending it from History.",
    'the-system-marked-this-clipboard-content-as-sensitive-so-it-was':
      'The system marked this clipboard content as sensitive, so it was skipped.',
    'this-device': 'This device',
    'this-device-about': 'About this device',
    'app-version': 'App version',
    'storage-management': 'Storage',
    'this-feature-isnt-available-yet-update-necto': "This feature isn't available yet. Update Necto.",
    'this-phone': 'This phone',
    'this-phone-was-removed-from-the-device-network-and-its-server-co':
      'This phone was removed from the device network and its server connection was closed. Ask the administrator for a new pairing code to connect again.',
    'unnamed-file': 'Unnamed file',
    unpin: 'Unpin',
    'unpin-this-entry': 'Unpin this entry',
    updating: 'Updating…',
    'view-verification-code': 'View verification code',
  },
  components: {
    'toast.index.dismiss': 'Dismiss',
    'clipboard-sync-dialog.index.content-was-found-in-the-clipboard-that-isnt-in-recent-history-y':
      "Content was found in the clipboard that isn't in recent history yet. Once synced, it will be sent to other devices in the same device network and saved in clipboard history.",
    'clipboard-sync-dialog.index.dont-sync': "Don't sync",
    'clipboard-sync-dialog.index.if-you-choose-dont-sync-this-device-will-remember-this-content-a':
      "If you choose Don't sync, this device will remember this content and stop asking; you can still send it manually from the Content page.",
    'clipboard-sync-dialog.index.remember-this-content-on-this-device-and-dont-prompt-again':
      "Remember this content on this device and don't prompt again",
    'clipboard-sync-dialog.index.sync-current-clipboard': 'Sync current clipboard?',
    'clipboard-sync-dialog.index.sync-to-other-devices': 'Sync to other devices',
    'clipboard-sync-dialog.index.syncing': 'Syncing…',
    'direction-tag.index.received': 'Received',
    'input-number.index.decrease': 'Decrease {0}',
    'input-number.index.increase': 'Increase {0}',
    'pair-request-dialog.index.allow-pairing': 'Allow pairing',
    'pair-request-dialog.index.allow-this-device-to-pair': 'Allow this device to pair',
    'pair-request-dialog.index.allow-this-device-to-pair-2': 'Allow this device to pair?',
    'pair-request-dialog.index.decline': 'Decline',
    'pair-request-dialog.index.decline-pairing-request': 'Decline pairing request',
    'pair-request-dialog.index.its-requesting-to-join-your-device-network-over-lan-allow-it-onl':
      "It's requesting to join your device network over LAN. Allow it only if you recognize this device, and first check the device ID below. After you allow it, a verification code will be shown that you'll need to check again.",
    'pair-request-dialog.index.pairing-lan-pairing': 'PAIRING · LAN pairing',
    'picker.index.close': 'Close picker',
    'picker.index.select': 'Select',
    'sas-dialog.index.check-the-new-devices-verification-code': "Check the new device's verification code",
    'sas-dialog.index.check-the-verification-code-on-the-other-device':
      'Check the verification code on the other device',
    'sas-dialog.index.confirm': 'Confirm',
    'sas-dialog.index.invitation-from': 'Invitation from {0}',
    'sas-dialog.index.join-the-device-network': 'Join the “{0}” device network',
    'sas-dialog.index.n-6-digit-verification-code': '6-digit verification code',
    'sas-dialog.index.n-6-digit-verification-code-2': '6-digit verification code {0}',
    'sas-dialog.index.new-device-wants-to-join-this-device-network-make-sure-the-6-dig':
      'New device {0} wants to join this device network. Make sure the 6-digit code it shows matches the one below.',
    'sas-dialog.index.one-time-verification-code': 'One-time verification code',
    'sas-dialog.index.security-security-check': 'SECURITY · Security check',
    'sas-dialog.index.the-desktop-app-shows-the-same-numbers-if-they-match-tap-confirm':
      'The desktop app shows the same numbers; if they match, tap “Confirm”.',
    'sas-dialog.index.they-dont-match-cancel': "They don't match — cancel",
    'sas-dialog.index.they-match-confirm': 'They match — confirm',
    'sas-dialog.index.this-phone-is-joining-the-device-network-make-sure-the-6-digit-c':
      "This phone is joining the device network. Make sure the 6-digit code shown on the other device exactly matches the one below; if not, cancel so you don't connect to the wrong device.",
    'share-progress-banner.index.cancel-share': 'Cancel share',
    'share-progress-banner.index.cancelling': 'Cancelling…',
    'share-progress-banner.index.cancelling-share': 'Cancelling share',
    'share-progress-banner.index.file-uploaded-waiting-for-the-recipient-to-accept':
      'File uploaded, waiting for the recipient to accept…',
    'share-progress-banner.index.preparing': 'Preparing',
    'share-progress-banner.index.preparing-files-you-can-use-other-pages-while-sending':
      '{0} · Preparing files. You can use other pages while sending',
    'share-progress-banner.index.sending': 'Sending {0}',
    'share-progress-banner.index.sent-waiting-for-confirmation': 'Sent {0}, waiting for confirmation',
    'share-progress-banner.index.sharing-sending-share': 'SHARING · Sending share',
    'share-progress-banner.index.sharing-waiting-for-confirmation': 'SHARING · Waiting for confirmation',
    'share-progress-banner.index.you-can-use-other-pages-while-sending':
      '{0} / {1} · You can use other pages while sending',
    'share-progress-banner.index.waiting': 'Waiting',
    'share-progress-banner.index.sending-now': 'Sending',
    'share-progress-banner.index.sending-now-percent': 'Sending {0}%',
    'share-progress-banner.index.delivered': 'Delivered',
    'share-progress-banner.index.rejected': 'Rejected',
    'share-progress-banner.index.declined': 'Declined by recipient',
    'share-progress-banner.index.cancelled': 'Cancelled',
    'share-progress-banner.index.cancel-target': 'Cancel sending to {0}',
    'share-progress-banner.index.send-failed': 'Failed',
    'share-progress-banner.index.delivered-count': '{0}/{1} delivered',
    'share-progress-banner.index.lan-sending': 'LAN · Sending over local network',
    'share-progress-banner.index.server-upload-eyebrow': 'UPLOADING TO SERVER · Uploading to server',
    'share-progress-banner.index.server-upload-waiting': 'UPLOADED TO SERVER · Uploaded, waiting for devices',
    'share-progress-banner.index.server-upload-target': 'This device → server',
    'share-progress-banner.index.server-upload-waiting-state': 'Waiting for devices',
    'incoming-file-progress-banner.index.receiving': 'RECEIVING · Receiving',
    'incoming-file-progress-banner.index.saving': 'SAVING · Saving',
    'incoming-file-progress-banner.index.receiving-file': 'Receiving {0}',
    'incoming-file-progress-banner.index.saving-file': 'Saving {0}',
    'incoming-file-progress-banner.index.from': 'From {0}',
    'incoming-file-progress-banner.index.decline': 'Decline',
    'incoming-file-progress-banner.index.decline-file': 'Decline {0}',
    'incoming-file-progress-banner.index.source-lan': 'LAN',
    'incoming-file-progress-banner.index.source-server': 'Server',
    'status-badge.index.connection-status': 'Connection status: {0}',
  },
  constants: {
    'theme.blue': 'Clear sky',
    'theme.calm-mist-blue-paper-with-a-navy-sidebar-suited-to-long-work-ses':
      'Cool sky paper and a soft slate-blue accent for long focus sessions.',
    'theme.crisp-teal-paper-with-a-deep-teal-primary-clear-information-with':
      'Mint paper and a deep-teal accent — calm and fresh.',
    'theme.teal': 'Mint',
    'theme.warm-paper-texture-with-pine-accents-nectos-classic-look':
      'Cream paper and white cards with terracotta accents and soft tinted tiles.',
    'theme.violet': 'Wisteria',
    'theme.cocoa': 'Cocoa',
    'theme.yuzu': 'Yuzu',
    'theme.lilac-paper-with-a-soft-violet-accent-calm-and-soft':
      'Lilac paper and a soft violet accent — gentle and calm.',
    'theme.latte-paper-with-a-warm-caramel-accent-cozy-and-readable':
      'Latte paper and a warm caramel accent — cozy and easy on the eyes.',
    'theme.citrus-cream-paper-with-an-olive-gold-accent-fresh-and-distinct':
      'Citrus-cream paper and an olive-gold accent — fresh and distinct.',
  },
  hooks: {
    'use-clipboard-history-actions.cleared-unpinned-records': 'Cleared {0} unpinned records.',
    'use-clipboard-history-actions.cleared-unpinned-records_one': 'Cleared {0} unpinned record.',
    'use-clipboard-history-actions.cleared-unpinned-records_other': 'Cleared {0} unpinned records.',
    'use-clipboard-history-actions.clipboard-record-deleted': 'Clipboard record deleted.',
    'use-clipboard-history-actions.copied-the-files-save-path': "Copied the file's save path.",
    'use-clipboard-history-actions.copied-to-the-system-clipboard': 'Copied to the system clipboard.',
    'use-clipboard-history-actions.sent-this-sensitive-record-once': 'Confirmed sending this sensitive record once.',
    'use-clipboard-history-actions.sent-this-record-again': 'Sent this record again.',
    'use-clipboard-history-actions.file-record-deleted-the-file-saved-on-this-device-wont-be-delete':
      "File record deleted; the file saved on this device won't be deleted.",
    'use-clipboard-history-actions.file-record-pinned': 'File record pinned.',
    'use-clipboard-history-actions.file-record-unpinned': 'File record unpinned.',
    'use-clipboard-history-actions.pinned': 'Pinned.',
    'use-clipboard-history-actions.unpinned': 'Unpinned.',
  },
  'pages-devices': {
    'device-detail.allow-it-to-send': 'Allow it to send',
    'device-detail.allow-receiving-sync-data-from-this-device': 'Allow receiving sync data from this device',
    'device-detail.allow-sending-clipboard-content-and-files-to-this-device':
      'Allow sending clipboard content and files to this device',
    'device-detail.allow-sending-to-this-device': 'Allow sending to this device',
    'device-detail.allow-sending-to-this-device-2': 'Allow sending to this device',
    'device-detail.allow-this-device-to-send': 'Allow this device to send',
    'device-detail.at-least-one-connection-is-available': 'At least one connection is available.',
    'device-detail.available-on-lan': 'Available on LAN',
    'device-detail.back-to-device-list': 'Back to device list',
    'device-detail.confirm-removal': 'Confirm removal',
    'device-detail.control-sending-to-and-receiving-from-this-device-separately-bel':
      'Control sending to and receiving from this device separately; below are device-level permissions by content type. A direction switch toggles every category at once and turns on whenever any category is enabled. Adjust global defaults in “Settings → Sync permissions”.',
    'device-detail.device-details': 'Device details',
    'device-detail.devices-device-details': 'DEVICES · Device details',
    'device-detail.entries': '{0} entries',
    'device-detail.entries_one': '{0} entry',
    'device-detail.entries_other': '{0} entries',
    'device-detail.it-may-have-been-removed-from-the-device-network-go-back-to-the':
      'It may have been removed from the device network. Go back to the device list to view other devices.',
    'device-detail.items': '{0} items',
    'device-detail.items_one': '{0} item',
    'device-detail.items_other': '{0} items',
    'device-detail.lan-pairing-remains-available': '; LAN pairing remains available.',
    'device-detail.lan-pairing-with-removed': 'LAN pairing with {0} removed.',
    'device-detail.last-sync': 'Last sync',
    'device-detail.no-active-connection-detected-and-this-device-wasnt-found-on-the':
      "No active connection detected, and this device wasn't found on the current Wi-Fi.",
    'device-detail.no-records-yet': 'No records yet',
    'device-detail.platform': 'Platform',
    'device-detail.receive-and-save-the-clipboard-and-files-sent-from-this-device':
      'Receive and save the clipboard and files sent from this device',
    'device-detail.receive-sync-data-from-this-device': 'Receive sync data from this device',
    'device-detail.received-clipboard': 'Received clipboard',
    'device-detail.received-files': 'Received files',
    'device-detail.receiving-data-from-this-device-is-allowed': 'Receiving data from this device is allowed.',
    'device-detail.receiving-data-from-this-device-is-off': 'Receiving data from this device is off.',
    'device-detail.records-from-this-device': 'Records from this device',
    'device-detail.remove-lan-pairing': 'Remove LAN pairing',
    'device-detail.remove-lan-pairing-with': 'Remove LAN pairing with {0}?',
    'device-detail.remove-server-access': 'Remove server access',
    'device-detail.remove-server-access-for': 'Remove server access for {0}?',
    'device-detail.removed-server-access-for': 'Removed server access for {0}{1}',
    'device-detail.removing': 'Removing…',
    'device-detail.send-to-it': 'Send to it',
    'device-detail.send-to-this-device': 'Send to this device',
    'device-detail.sending-to-this-device-is-allowed': 'Sending to this device is allowed.',
    'device-detail.sending-to-this-device-is-off': 'Sending to this device is off.',
    'device-detail.stats-come-from-the-sync-history-currently-kept-on-this-device-a':
      'Stats come from the sync history currently kept on this device and include only content received from this device.',
    'device-detail.status-device-status': 'STATUS · Device status',
    'device-detail.sync-control-sync-controls': 'SYNC CONTROL · Sync controls',
    'device-detail.sync-sync-data': 'SYNC · Sync data',
    'device-detail.sync-with-this-device': 'Sync with this device',
    'device-detail.that-device-will-no-longer-be-able-to-access-this-devices-conten':
      "That device will no longer be able to access this device's content through the server, and the server device network key will be updated. LAN pairing for the same device is unaffected and must be removed separately. Content already received won't be erased remotely. This action can't be undone.",
    'device-detail.the-other-device-hasnt-allowed-receiving': "The other device hasn't allowed receiving: ",
    'device-detail.this-device-is-no-longer-in-the-device-list': 'This device is no longer in the device list.',
    'device-detail.this-device-was-found-on-the-current-wi-fi-and-can-connect-direc':
      'This device was found on the current Wi-Fi and can connect directly over LAN.',
    'device-detail.this-only-removes-the-lan-pairing-between-this-phone-and-the-dev':
      "This only removes the LAN pairing between this phone and the device; the server device network and other pairings are unaffected. Content already received won't be erased remotely. This can't be undone.",
    'device-detail.total-file-size': 'Total file size',
    'device-detail.view-this-devices-status-info-and-sync-statistics':
      "View this device's status, info, and sync statistics.",
    'index.cant-show-this-devices-qr-code-update-necto-and-try-again':
      "Can't show this device's QR code. Update Necto and try again.",
    'index.connected-to-server-reconnects-automatically-when-the-network-re':
      'Connected to server. Reconnects automatically when the network returns',
    'index.connected-via-server': 'Connected via server',
    'index.connecting-to-server': 'Connecting to server',
    'index.connection-source': 'Connection source: {0}',
    'index.current-connection': 'Current connection: {0}',
    'index.local-history': 'Local history',
    'index.other-devices': 'Other devices',
    'index.recently-captured': 'Recently captured',
    'index.device-list': 'Device list',
    'index.devices': '{0} devices',
    'index.devices-devices': 'DEVICES · Devices',
    'index.devices_one': '{0} device',
    'index.devices_other': '{0} devices',
    'index.each-device-row-shows-whether-it-came-from-lan-pairing-or-remote':
      'Each device row shows whether it came from LAN pairing or remote server, and which route is currently available.',
    'index.found-now': '· Found now',
    'index.generate-this-devices-qr-code': "Generate this device's QR code",
    'index.generating-this-devices-qr-code': "Generating this device's QR code…",
    'index.hide-offline-devices': 'Hide offline devices',
    'index.offline-devices-are-hidden': 'Offline devices are hidden. Show them to see them again.',
    'index.history-still-available': 'History still available',
    'index.if-the-other-device-also-has-necto-open-it-should-appear-here':
      'If the other device also has Necto open, it should appear here.',
    'index.lan': 'LAN',
    'index.lan-pairing': 'LAN pairing',
    'index.lan-pairing-started-check-the-6-digit-verification-code':
      'LAN pairing started. Check the 6-digit verification code.',
    'index.last-scan': 'Last scan: ',
    'index.make-sure-the-other-device-has-necto-open-and-is-connected-to-th':
      'Make sure the other device has Necto open and is connected to the same Wi-Fi as this phone (with AP isolation disabled on the router).',
    'index.manage-this-device-lan-devices-and-server-connections':
      'Manage this device, LAN devices, and server connections.',
    'index.nearby-devices': 'Nearby devices',
    'index.nearby-nearby-devices': 'NEARBY · Nearby devices',
    'index.no-device-list-received-yet': 'No device list received yet.',
    'index.no-lan-devices-found': 'No LAN devices found',
    'index.no-other-devices-are-online-right-now': 'No other devices are online right now.',
    'index.not-connected': 'Not connected',
    'index.not-connected-2': 'Not connected',
    'index.not-paired-yet': 'Not paired yet',
    'index.once-connected-to-a-server-devices-not-on-the-same-wi-fi-can-syn':
      'Once connected to a server, devices not on the same Wi-Fi can sync with encryption; pairing codes and device invitations are managed in the Server screen.',
    'index.open-necto-on-another-device-tap-scan-in-the-top-right-and-scan':
      'Open Necto on another device, tap “Scan” in the top right, and scan this QR code to pair with this device.',
    'index.pair-nearby-devices-below-or-connect-via-server-connection-other':
      'No device is paired yet, so files cannot be shared. Pair nearby devices below, or connect via “Server connection”; other devices and their connection methods will appear here.',
    'index.pair-with-nearby-device-over-lan': 'Pair with nearby device {0} over LAN',
    'index.paired': 'Paired',
    'index.peers-device-list': 'PEERS · Device list',
    'index.reading-this-devices-info': "Reading this device's info",
    'index.regenerate-this-devices-qr-code': "Regenerate this device's QR code",
    'index.remote-access-is-on-you-can-manage-server-devices': 'Remote access is on; you can manage server devices',
    'index.removed': 'Removed',
    'index.scanning-current-wi-fi': 'Scanning current Wi-Fi…',
    'index.server-access-was-removed-pair-again-to-reconnect': 'Server access was removed. Pair again to reconnect.',
    'index.server-connection': 'Server connection',
    'index.server-connection-2': 'Server connection: {0}, {1}',
    'index.server-server-connection': 'SERVER · Server connection',
    'index.server-settings': 'Server settings',
    'index.show-offline-devices': 'Show offline devices',
    'index.showing-devices': 'Showing {0} / {1} devices',
    'index.showing-devices_one': 'Showing {0} / {1} device',
    'index.showing-devices_other': 'Showing {0} / {1} devices',
    'index.starting-local-service': 'Starting local service',
    'index.sync-paused-reconnects-automatically-after-resuming': 'Sync paused. Reconnects automatically after resuming',
    'index.sync-remotely-and-invite-other-devices-after-connecting':
      'Sync remotely and invite other devices after connecting',
    'index.tap-the-button-below-to-generate-this-devices-qr-code':
      "Tap the button below to generate this device's QR code.",
    'index.temporarily-offline': 'Temporarily offline',
    'index.this-device': 'This device: {0}, {1}',
    'index.this-device-is-ready-no-internet-needed': 'This device is ready — no internet needed',
    'index.this-device-is-running': 'This device is running',
    'index.this-device-this-device': 'THIS DEVICE · This device',
    'index.this-devices-pairing-qr-code': "This device's pairing QR code",
    'index.this-devices-qr-code': "This device's QR code",
    'index.this-devices-qr-code-has-expired-generate-a-new-one':
      "This device's QR code has expired. Generate a new one.",
    'index.this-lists-nearby-devices-with-necto-open-on-the-same-wi-fi-tap':
      'This lists nearby devices with Necto open on the same Wi-Fi. Tap “Pair” and have the other device allow it, then check the 6-digit verification code. You can also tap “Scan” at the top right to scan a “This device” QR code generated on another device.',
    'index.this-version-doesnt-support-scanning-qr-codes-update-necto':
      "This version doesn't support scanning QR codes. Update Necto.",
    'index.unit-devices': 'devices',
    'local-device-card.lan-devices': 'LAN devices',
    'local-device-card.mobile': 'Mobile',
    'local-device-card.online-devices': 'Online devices',
    'local-device-card.server-access': 'Server access',
    'index.use-the-server-pairing-code-in-server-connection-on-this-page':
      'Use the server pairing code in “Server connection” on this page.',
    'index.view-device-details': 'View device details {0}',
    'index.waiting-for-a-lan-scan': 'Waiting for a LAN scan.',
    'index.waiting-for-another-device-to-scan': 'Waiting for another device to scan…',
    'index.joined-the-server-device-network-starting-sync': 'Joined the server device network. Starting sync.',
    'server-panel.ask-the-other-device-for-a-server-pairing-code': 'Ask the other device for a server pairing code.',
    'server-panel.connect-to-server-device-network': 'Connect to server device network',
    'server-panel.join-server-device-network': 'Join server device network',
    'server-panel.joining': 'Joining…',
    'server-panel.not-connected-description':
      'Join a server device network to sync encrypted content with devices outside this network. Use the pairing code below to get started.',
    'server-panel.paste-server-pairing-code': 'Paste server pairing code',
    'server-panel.remote-server-remote-access': 'REMOTE · Server remote access',
    'server-panel.server-access-has-been-removed-local-use-and-other-connections-a':
      'Server access has been removed. Local use and other connections are unaffected.',
    'server-panel.server-pairing-code': 'Server pairing code',
    'server-panel.this-is-the-second-way-to-connect-a-device-use-a-pairing-code-ge':
      'This is the second way to connect a device: use a pairing code generated by a device connected to a server to join the server device network and get remote reachability, relay, and offline delivery. No restart required, and LAN pairing is unaffected.',
  },
  'pages-history': {
    'components.content-detail.index.checksum-mismatch-reason': 'The file failed its integrity check.',
    'components.content-detail.index.storage-full-reason': "The recipient doesn't have enough free storage.",
    'components.content-detail.index.timeout-reason': 'The file transfer timed out.',
    'components.content-detail.index.reason': 'Reason',
    'components.content-detail.index.share-file': 'Share file',
    'components.content-detail.index.sharing-file': 'Sharing…',
    'components.content-detail.index.send-again': 'Send again',
    'components.content-detail.index.send-this-record-again': 'Send this record again',
    'components.content-detail.index.declining': 'Declining…',
    'components.content-detail.index.could-not-decline-the-incoming-file': "Couldn't decline the file. Try again.",
    'components.content-detail.index.chunks': '{0}/{1} chunks',
    'components.content-detail.index.file-actions-note':
      '“Share file” opens the system share sheet. “Copy path” only copies the saved location; it does not move or delete the file.',
    'components.content-detail.index.captured': 'Captured',
    'components.content-detail.index.cancelled': 'Cancelled',
    'components.content-detail.index.sending': 'Sending',
    'components.content-detail.index.clipboard-clipboard-details': 'CONTENT · Content details',
    'components.content-detail.index.clipboard-details': 'Content details',
    'components.content-detail.index.copies-on-some-devices-have-expired': 'Copies on some devices have expired.',
    'components.content-detail.index.copy-only-writes-to-the-system-clipboard-it-does-not-paste-into':
      '“Copy” only writes to the system clipboard; it does not paste into other apps automatically or send to other devices.',
    'components.content-detail.index.copy-file-path-only-writes-to-the-saved-location':
      '“Copy path” only copies the saved file location; it does not move, resend, or delete the file.',
    'components.content-detail.index.declined': 'Declined',
    'components.content-detail.index.receiver-declined': 'Declined by recipient',
    'components.content-detail.index.delivered': 'Delivered',
    'components.content-detail.index.partially-delivered': 'Partially delivered',
    'components.content-detail.index.delivery-expired': 'Delivery expired.',
    'components.content-detail.index.delivery-records': 'Delivery history',
    'components.content-detail.index.all-devices': 'All devices',
    'components.content-detail.index.expired': 'Expired',
    'components.content-detail.index.format': 'Format',
    'components.content-detail.index.file-path': 'Saved to',
    'components.content-detail.index.image-preview': 'Image preview',
    'components.content-detail.index.retry-count': 'Retry count',
    'components.content-detail.index.retry-send': 'Retry send',
    'components.content-detail.index.retry-count-value': 'Retried {0} times',
    'components.content-detail.index.receive-state': 'Receiving status',
    'components.content-detail.index.received': 'Received',
    'components.content-detail.index.receiving': 'Receiving',
    'components.content-detail.index.recipient-declined-reason': 'The recipient declined this file.',
    'components.content-detail.index.you-declined-reason': 'You declined this file.',
    'components.content-detail.index.recipient-cancelled-reason': 'The recipient cancelled receiving this file.',
    'components.content-detail.index.sender-cancelled-reason': 'The sender cancelled this file.',
    'components.content-detail.index.retry-limit-reason': 'The maximum retry count was reached.',
    'components.content-detail.index.it-may-have-been-deleted-or-cleared-go-back-to-clipboard-history':
      'It may have been deleted or cleared. Go back to content history to view other items.',
    'components.content-detail.index.partially-expired': 'Partially expired',
    'components.content-detail.index.pending': 'Pending',
    'components.content-detail.index.send-failed': 'Send failed',
    'components.content-detail.index.sensitive-content-saved-in-this-devices-history-but-not-written':
      "Sensitive content: saved in this device's history but not written to the clipboard or sent automatically. Tap “Confirm send” to send it once, or “Copy” to put it back manually.",
    'components.content-detail.index.confirm-send': 'Confirm send',
    'components.content-detail.index.confirm-sending-this-sensitive-record-once':
      'Confirm sending this sensitive record once',
    'components.content-detail.index.skipped': 'Skipped',
    'components.content-detail.index.source': 'Source',
    'components.content-detail.index.the-receiver-has-turned-off-receiving-for-this-content-type':
      'The receiver has turned off receiving for this content type.',
    'components.content-detail.index.the-receiver-has-turned-off-reconnect-catch-up':
      'The receiver has turned off reconnect catch-up.',
    'components.content-detail.index.the-recipient-was-removed-from-the-device-network':
      'The recipient was removed from the device network.',
    'components.content-detail.index.you-cancelled-sending-this-file-to-this-device':
      'You cancelled sending this file to this device.',
    'components.content-detail.index.this-device-has-turned-off-sending-for-this-content-type':
      'This device has turned off sending for this content type.',
    'components.content-detail.index.this-record-is-no-longer-in-clipboard-history':
      "This record is no longer in this device's content history.",
    'components.content-detail.index.view-the-full-content-and-put-it-back-on-the-system-clipboard':
      'View the full content and put it back on the system clipboard.',
    'components.content-detail.index.view-the-files-save-path-and-available-actions':
      'View file information, transfer progress, saved location, and available actions.',
    'components.content-row.index.copy-path': 'Copy path',
    'components.content-row.index.copy-this-files-save-path': "Copy this file's save path",
    'components.content-row.index.delete-record': 'Delete record {0}',
    'components.content-row.index.saved-to': 'Saved to',
    'components.content-row.index.sensitive': 'Sensitive',
    'components.content-row.index.show-actions': 'Show actions',
    'components.content-row.index.file-not-available-for-sharing':
      "The file is no longer saved on this device, so it can't be shared.",
    'components.content-row.index.view-details': 'View details',
    'components.content-row.index.view-clipboard-details': 'View clipboard details',
    'content-list.description': 'Send, sync, and browse clipboard content and file records saved on this device.',
    'content-list.task-manager': 'Task manager',
    'content-list.task-manager-description': '{0} in progress · {1} waiting to retry',
    'content-list.task-manager-empty': 'No active or retrying tasks',
    'content-list.open-task-manager': 'Open sync task manager',
    'content-list.search-placeholder': 'Search content, file names, or devices…',
    'content-list.search-label': 'Search content history',
    'content-list.clear-search': 'Clear search',
    'content-list.reset-filters': 'Clear search and filters',
    'content-list.no-content-yet': 'No content history yet.',
    'content-list.no-content-yet-description':
      'Send text or sync the clipboard; images, files, and other content you send or receive will appear here.',
    'content-list.no-content-matches': 'No content matches the current filters.',
    'content-list.no-content-matches-description': 'Try a different content type or search term.',
    'content-list.footnote':
      'Clipboard content syncs automatically; files use the system share menu. Received files stay on this device after their records are cleared.',
    'history-list.all': 'All',
    'history-list.pinned-only': 'Pinned only',
    'history-list.clear': 'Clear',
    'history-list.clear-all': 'Clear all',
    'history-list.clear-content-history': 'Clear content history',
    'history-list.clear-content-history-2': 'Clear content history?',
    'history-list.clearing': 'Clearing…',
    'history-list.clipboard-content-syncs-automatically-just-confirm-the-prompt-wh':
      'Clipboard content syncs automatically; just confirm the prompt when you return to Necto.',
    'history-list.clipboard-content-syncs-automatically-text-images-and-rich-text':
      'Clipboard content syncs automatically; text, images, and rich text sent or received will appear here.',
    'history-list.entries': '{0}, {1} entries',
    'history-list.entries_one': '{0}, {1} entry',
    'history-list.entries_other': '{0}, {1} entries',
    'history-list.file-history': 'File history',
    'history-list.files-are-sent-through-the-system-share-menu-received-and-sent-f':
      'Files are sent through the system share menu; received and sent files are listed here.',
    'history-list.filtered-to-items': 'Filtered to {0} items',
    'history-list.filtered-to-items_one': 'Filtered to {0} item',
    'history-list.filtered-to-items_other': 'Filtered to {0} items',
    'history-list.no-clipboard-content-matches-the-current-filters':
      'No clipboard content matches the current filters.',
    'history-list.no-clipboard-history-yet': 'No clipboard history yet.',
    'history-list.no-file-history-yet': 'No file history yet.',
    'history-list.no-files-match-the-current-filters': 'No files match the current filters.',
    'history-list.received-files-are-saved-on-this-device-clearing-records-wont-de':
      "Received files are saved on this device; clearing records won't delete saved files.",
    'history-list.search-clipboard-content-or-device-names': 'Search clipboard content or device names…',
    'history-list.search-clipboard-history': 'Search clipboard history',
    'history-list.search-file-history': 'Search file history',
    'history-list.search-file-names-or-device-names': 'Search file names or device names…',
    'history-list.send-text-or-sync-the-current-clipboard-clipboard-history-suppor':
      'Send text or sync the current clipboard; clipboard history supports search, filters, and pinning.',
    'history-list.sync-clipboard': 'Send current clipboard',
    'history-list.sync-current-clipboard': 'Send current clipboard',
    'history-list.syncing': 'Syncing…',
    'history-list.tap-share-in-other-apps-and-choose-necto-to-send-files-sent-and':
      'Tap Share in other apps and choose Necto to send files; sent and received files will appear here.',
    'history-list.this-device-stores-entries': 'This device stores {0} entries',
    'history-list.this-device-stores-entries_one': 'This device stores {0} entry',
    'history-list.this-device-stores-entries_other': 'This device stores {0} entries',
    'history-list.this-device-stores-file-records': 'This device stores {0} file records',
    'history-list.this-device-stores-file-records_one': 'This device stores {0} file record',
    'history-list.this-device-stores-file-records_other': 'This device stores {0} file records',
    'history-list.this-will-clear-unpinned-content-history-saved-on-this-phone-inc':
      "This will clear unpinned content history saved on this phone, including text, image, and file records; pinned entries and files saved on this device are unaffected. This can't be undone.",
    'history-list.this-will-remove-this-file-record-files-already-saved-on-this-de':
      "This will remove this file record; files already saved on this device won't be deleted, and the record can't be recovered.",
    'history-list.try-a-different-content-type-or-search-term': 'Try a different content type or search term.',
    'history-list.try-a-different-search-term': 'Try a different search term.',
  },
  'pages-onboarding': {
    'index.clipboard-file-and-notification-sync': 'Clipboard, file, and notification sync',
    'index.devices-found': '{0} devices found',
    'index.devices-found_one': '{0} device found',
    'index.devices-found_other': '{0} devices found',
    'index.initialization-failed': 'Initialization failed',
    'index.joining-a-server-device-network-requires-a-pairing-code-generate':
      "Joining a server device network requires a pairing code generated by a device already connected to that server. Have the other device generate a code in “Devices → Server connection”, then scan the QR code on screen or paste it below. You'll need to verify a 6-digit code during pairing.",
    'index.knot': '· Knot',
    'index.lan-lan-pairing': 'LAN · LAN pairing',
    'index.lan-pairing-is-only-established-by-scanning-here-devices-with-ne':
      'LAN pairing is only established by scanning here: devices with Necto open on the same Wi-Fi are listed here. Tap Pair and verify the 6-digit code to establish a LAN connection; no pairing code is needed.',
    'index.loading-local-data': 'Loading local data…',
    'index.looking-for-lan-devices': 'Looking for LAN devices…',
    'index.looking-for-necto-devices-on-your-lan': 'Looking for Necto devices on your LAN…',
    'index.necto-mobile-local-first-end-to-end-encrypted': 'Necto Mobile · Local-first, end-to-end encrypted',
    'index.no-lan-devices-found-make-sure-necto-is-open-on-the-other-device':
      "No LAN devices found. Make sure Necto is open on the other device and that it's on the same Wi-Fi as this phone.",
    'index.pair-with-lan-device': 'Pair with LAN device {0}',
    'index.pairing-cancelled-this-pairing-code-is-no-longer-valid-generate':
      'Pairing cancelled. This pairing code is no longer valid; generate a new one on the device that issued it and try again.',
    'index.pairing-code': 'Pairing code',
    'index.pairing-failed-check-the-pairing-code-and-network-then-try-again':
      'Pairing failed. Check the pairing code and network, then try again.',
    'index.pairing-was-declined-generate-a-new-pairing-code-on-the-device-s':
      'Pairing was declined. Generate a new pairing code on the device showing it and try again.',
    'index.paste-from-clipboard': 'Paste from clipboard',
    'index.paste-pairing-code': 'Paste pairing code',
    'index.scan-for-lan-devices-again': 'Scan for LAN devices again',
    'index.scan-for-nearby-devices-to-pair-over-lan': 'Scan for nearby devices to pair over LAN',
    'index.scanning-code': 'Scanning code…',
    'index.server-server': 'SERVER · Server',
    'index.shared-text-images-or-files-are-added-to-the-send-queue-necto-se':
      'Pair a device before sharing files; once paired, share files through the system share menu.',
    'index.the-device-showing-the-pairing-code-isnt-responding-make-sure-it':
      "The device showing the pairing code isn't responding. Make sure it's online, then generate a new pairing code and try again.",
    'index.theres-no-text-in-the-clipboard-copy-the-pairing-code-generated':
      "There's no text in the clipboard. Copy the pairing code generated on the desktop first.",
    'index.this-device-has-been-removed': 'This device has been removed',
    'index.this-pairing-code-has-already-been-used-or-cancelled-generate-a':
      'This pairing code has already been used or cancelled. Generate a new one. Each code can only be used for one new device.',
    'index.this-pairing-code-has-expired-generate-a-new-one-on-the-device-t':
      'This pairing code has expired. Generate a new one on the device that issued it and try again. Each code can only be used for one new device.',
    'index.this-version-doesnt-support-lan-device-discovery-so-lan-pairing':
      "This version doesn't support LAN device discovery, so LAN pairing is unavailable. Use the pairing code below to connect to a server.",
    'index.unknown-error': 'Unknown error',
    'index.waiting-for-a-lan-device-scan': 'Waiting for a LAN device scan.',
  },
  'pages-overview': {
    'index.background-keep-alive': 'Background keep-alive',
    'index.captured-today': 'Captured today',
    'index.checked-when-you-return-to-the-app-you-can-also-send-from-the-sh':
      'Checked when you return to the app; you can also send from the share menu',
    'index.clipboard-reading': 'Clipboard reading',
    'index.content-is-saved-on-this-device-first-connection-status-is-on-th':
      'Content is saved on this device first; connection status is on the “Devices” page.',
    'index.entries-captured-in-the-last-7-days': '{0} entries captured in the last 7 days',
    'index.entries-captured-in-the-last-7-days_one': '{0} entry captured in the last 7 days',
    'index.entries-captured-in-the-last-7-days_other': '{0} entries captured in the last 7 days',
    'index.excluded-from-cleanup': 'Excluded from cleanup',
    'index.files': '· Files',
    'index.fri': 'Fri',
    'index.items-last-7-days': 'items · last 7 days',
    'index.last-7-days': 'Last 7 days',
    'index.last-captured': 'Last captured',
    'index.local-runtime-local-runtime': 'LOCAL RUNTIME · Local runtime',
    'index.local-runtime-status-capture-cadence-and-recent-records':
      'Local runtime status, capture cadence, and recent records.',
    'index.manually-triggered': 'Manually triggered',
    'index.mon': 'Mon',
    'index.no-records-yet': 'No records yet.',
    'index.not-checked': 'Not checked',
    'index.on-this-device': 'On this device',
    'index.once-you-receive-or-send-content-daily-capture-counts-will-appea':
      'Once you receive or send content, daily capture counts will appear here.',
    'index.once-you-receive-or-send-content-recent-records-will-appear-here':
      'Once you receive or send content, recent records will appear here.',
    'index.overview-overview': 'OVERVIEW · Overview',
    'index.recent-recent': 'RECENT · Recent',
    'index.recent-records': 'Recent records',
    'index.recording': 'Recording',
    'index.records-on-this-device': 'Records on this device',
    'index.rhythm-capture-rhythm': 'RHYTHM · Capture rhythm',
    'index.runtime-runtime-info': 'RUNTIME · Runtime info',
    'index.sat': 'Sat',
    'index.saved-history-wont-be-affected-you-can-resume-here-when-needed':
      "Saved history won't be affected. You can resume here when needed.",
    'index.sync-resumes-automatically-at': 'Sync resumes automatically at {0}.',
    'index.saved-on-this-device': 'Saved on this device',
    'index.sensitive-flag': 'Sensitive flag',
    'index.sun': 'Sun',
    'index.sync-is-on-for-this-device': 'Sync is on for this device',
    'index.sync-is-paused-on-this-device': 'Sync is paused on this device',
    'index.text-files': 'Text & files',
    'index.this-device-only-by-default': 'This device only by default',
    'index.thu': 'Thu',
    'index.today': 'Today',
    'index.try-copying-some-text': 'Try copying some text',
    'index.tue': 'Tue',
    'index.unit-entries': 'items',
    'index.waiting-for-the-first-capture': 'Waiting for the first capture',
    'index.wed': 'Wed',
  },
  'pages-send': {
    'index.current-clipboard-content-filled-in-you-can-keep-editing':
      'Current clipboard content filled in. You can keep editing.',
    'index.enter-text-to-send': 'Enter text to send…',
    'index.files-are-sent-over-the-encrypted-file-channel-and-added-to-file':
      'Files are sent over the encrypted file channel and added to file history.',
    'index.fill-with-clipboard-text': 'Fill with clipboard text',
    'index.lan-sending': 'LAN sending',
    'index.no-devices-can-receive-content-yet-connect-one-from-the-devices':
      'No devices can receive content yet. Connect one from the “Devices” page first.',
    'index.saved-to-this-devices-history-and-queued-to-send': "Saved to this device's history and queued to send.",
    'index.send-files-from-the-share-menu': 'Send files from the share menu',
    'index.send-send-content': 'SEND · Send content',
    'index.send-text': 'Send text',
    'index.sending': 'Sending…',
    'index.sent-as-soon-as-you-type-it-sent-items-will-appear-in-clipboard':
      'Sent as soon as you type it; sent items will appear in clipboard history.',
    'index.sent-over-lan': 'Sent over LAN.',
    'index.sent-over-the-fallback-route': 'Sent over the fallback route.',
    'index.sent-to-other-devices': 'Sent to other devices.',
    'index.sent-via-direct-connection': 'Sent via direct connection.',
    'index.sync-paused-resume-to-send': 'Sync paused. Resume to send',
    'index.tap-share-in-photos-files-or-another-app-and-choose-necto-to-sen':
      'Tap “Share” in Photos, Files, or another app and choose Necto to send documents, images, archives, or files of any format securely. If the server is offline, Necto will still try paired devices on the same LAN. Received files appear on the Files page.',
    'index.text-send-text': 'TEXT · Send text',
    'index.text-to-send': 'Text to send',
    'index.the-device-is-temporarily-offline-your-content-is-saved-and-will':
      'The device is temporarily offline. Your content is saved and will be sent automatically when it comes online.',
    'index.theres-no-text-in-the-clipboard': "There's no text in the clipboard.",
    'index.type-text-or-share-files-from-the-share-menu-clipboard-content-s':
      'Type text or share files from the share menu. Clipboard content syncs automatically; just come back to Necto to confirm when needed.',
    'index.will-try-sending-over-lan': 'Will try sending over LAN…',
  },
  'pages-settings': {
    'sync-settings.device-list-devices': 'Devices list',
    'sync-settings.device-list-display': 'Device list display',
    'sync-settings.device-list-display-description':
      'When enabled, the Devices page lists only devices that are online. Records and content from offline devices stay on this phone.',
    'about-settings.about-about': 'ABOUT · About',
    'about-settings.is-encrypted-in-transit-only-between-this-device-and-paired-devi':
      'is encrypted in transit only between this device and paired devices.',
    'about-settings.local-first-end-to-end-encrypted-sync-your-clipboard-files-and-n':
      'Local-first, end-to-end encrypted. Sync your clipboard, files, and notifications.',
    'about-settings.necto-mobile': 'Necto Mobile',
    'about-settings.settings-about': 'SETTINGS · About',
    'about-settings.tie-your-devices-into-a-knot': 'Tie your devices into a knot.',
    'about-settings.tie-your-devices-into-a-knot-data-on': 'Tie your devices into a knot. Data on',
    'appearance-settings.after-switching-interface-text-prompts-and-time-format-all-chang':
      'After switching, interface text, prompts, and time format all change together.',
    'appearance-settings.choose-a-color-scheme-buttons-cards-status-colors-and-charts-swi':
      'Choose a color scheme; buttons, cards, status colors, and charts switch together to keep the UI consistent.',
    'appearance-settings.current-appearance-current-language-these-preferences-arent-sync':
      "Current appearance: {theme} · Current language: {locale}. These preferences aren't synced to other devices.",
    'appearance-settings.display-language': 'Display language',
    'appearance-settings.settings-appearance-language': 'SETTINGS · Appearance & language',
    'appearance-settings.theme': 'Theme',
    'appearance-settings.theme-and-language-are-saved-only-on-this-device-and-take-effect':
      'Theme and language are saved only on this device and take effect as soon as you select them.',
    'battery-settings.battery-optimization': 'Battery optimization',
    'battery-settings.battery-optimization-disabled': 'Battery optimization disabled',
    'battery-settings.battery-optimization-not-disabled-may-be-suspended-by-the-system':
      'Battery optimization not disabled (may be suspended by the system)',
    'battery-settings.checking': 'Checking…',
    'battery-settings.even-if-the-system-suspends-it-the-server-keeps-text-and-files-s':
      "Even if the system suspends it, the server keeps text and files sent to it; they'll be picked up on the next connection. The notification bar shows sync status.",
    'battery-settings.ignoring-battery-optimization-reduces-the-chance-of-being-suspen':
      'Ignoring battery optimization reduces the chance of being suspended after the screen locks. Some manufacturers also require allowing Necto to start automatically in system settings.',
    'battery-settings.manage': 'Manage',
    'battery-settings.open-settings': 'Open settings',
    'battery-settings.settings-background-activity': 'SETTINGS · Background activity',
    'components.editable-setting-row.tap-to-edit': 'Tap to edit.',
    'components.settings-section-shell.index.back-to-settings': 'Back to settings',
    'device-settings.device-model': 'Device model',
    'device-settings.device-name': 'Device name',
    'device-settings.device-name-saved-but-the-other-device-may-need-a-refresh':
      'Device name saved. Other devices may show the new name after their next refresh.',
    'device-settings.device-name-saved': 'Device name saved.',
    'device-settings.rename-this-device-or-view-its-model-and-device-id':
      'Change how this device appears to paired devices, or view its model and device ID.',
    'device-settings.save-device-name': 'Save device name',
    'device-settings.save-name': 'Save name',
    'device-settings.saving': 'Saving…',
    'device-settings.settings-this-device': 'SETTINGS · This device',
    'device-settings.settings-this-device-about': 'SETTINGS · About this device',
    'device-settings.the-device-key-does-not-change-and-the-existing-pairing-keeps-working':
      'The device key does not change and existing pairings keep working.',
    'device-settings.the-device-name-appears-in-other-devices-lists-the-device-key-is':
      "The device name appears in other devices' lists. The device key is encrypted by system secure storage and stays only on this phone.",
    'device-settings.the-name-is-shown-to-paired-devices-and-does-not-change-this-devic':
      'The name is only a display name shown to paired devices and does not affect identity or security. Maximum 120 characters.',
    'device-settings.view-device-name-model-and-device-id': 'View device name, model, and device ID.',
    'index.back-to-devices': 'Back to devices',
    'limit-settings.auto-apply-window-for-reconnect-catch-up-minutes':
      'Auto-apply window for reconnect catch-up (minutes)',
    'limit-settings.clipboard-retention': 'Clipboard retention',
    'limit-settings.clipboard-retention-policy-saved': 'Clipboard retention policy saved.',
    'limit-settings.keep-days': 'Keep at most (days)',
    'limit-settings.keep-items': 'Unpinned item limit',
    'limit-settings.pinned-entries-and-file-records-are-not-governed-by-this-limit-set-0':
      'Pinned entries and file records are not governed by this policy; set 0 for either dimension to make it unlimited.',
    'limit-settings.retention-days-must-be-between-0-and-3650-0-means-unlimited':
      'Retention days must be between 0 and 3650 (0 means no limit).',
    'limit-settings.retention-items-must-be-between-0-and-50000-0-means-unlimited':
      'Item limit must be between 0 and 50000 (0 means no limit).',
    'limit-settings.save-clipboard-retention-policy': 'Save clipboard retention policy',
    'limit-settings.unpinned-clipboard-entries-older-than-the-day-limit-or-beyond-the-item-li':
      'Unpinned clipboard entries older than the day limit or beyond the item limit are pruned automatically when new content is added.',
    'limit-settings.clipboard-auto-apply-duration-saved': 'Clipboard auto-apply duration saved.',
    'limit-settings.clipboard-auto-apply-time-must-be-between-0-and-10080-minutes-0':
      'Clipboard auto-apply time must be between 0 and 10080 minutes (0 means no limit).',
    'limit-settings.control-how-many-files-can-be-received-at-once-and-the-time-rang':
      'Control the clipboard retention policy, how many files can be received at once, the retry count for failed file shares, and the time range for auto-applying clipboard content during reconnect catch-up.',
    'limit-settings.during-reconnect-catch-up-remote-clipboard-content-older-than-th':
      "During reconnect catch-up, remote clipboard content older than the minutes below is saved to history only and won't automatically overwrite the current clipboard. 0 means no limit.",
    'limit-settings.outgoing-file-retry-count': 'File send retry count',
    'limit-settings.after-a-file-share-fails-it-retries-automatically-with-growing-intervals':
      'Failed file shares are retried automatically, with a longer wait before each retry. Default: 5 retries.',
    'limit-settings.file-retry-count-must-be-between-0-and-20': 'Retry count must be between 0 and 20.',
    'limit-settings.file-retry-count-saved': 'File send retry count saved.',
    'limit-settings.spool-storage': 'Local file spool',
    'limit-settings.spool-storage-description':
      'Temporary encrypted chunks kept on this device for resumable file sends and receives. Active transfers are protected.',
    'limit-settings.storage-management': 'Storage management',
    'limit-settings.storage-management-description':
      "This device's temporary encrypted chunk spool. It is local only and never synced; clearing it does not affect files already received or sent.",
    'limit-settings.spool-usage': 'Used / limit',
    'limit-settings.spool-reclaimable': 'Reclaimable',
    'limit-settings.spool-last-cleanup': 'Last cleanup',
    'limit-settings.never-cleaned': 'Never',
    'limit-settings.spool-over-limit': 'Over the limit: new incoming files will be refused until space is reclaimed.',
    'limit-settings.clean-spool-now': 'Clean now',
    'limit-settings.spool-cleaned': 'Cleanup complete.',
    'limit-settings.spool-max-mib': 'Spool storage limit (MiB)',
    'limit-settings.spool-max-error': 'Spool limit must be between 64 and 8192 MiB.',
    'limit-settings.spool-ttl-hours': 'Spool retention (hours)',
    'limit-settings.spool-ttl-error': 'Spool retention must be between 1 and 720 hours.',
    'limit-settings.spool-policy-saved': 'Spool storage policy saved.',
    'limit-settings.save-spool-policy': 'Save spool storage policy',
    'limit-settings.save-outgoing-file-retry-count': 'Save file send retry count',
    'limit-settings.save': 'Save',
    'limit-settings.save-max-concurrent-incoming-files': 'Save max concurrent incoming files',
    'limit-settings.save-reconnect-catch-up-auto-apply-minutes': 'Save reconnect catch-up auto-apply minutes',
    'limit-settings.saving': 'Saving…',
    'limit-settings.settings-files-clipboard': 'SETTINGS · Files & clipboard',
    'limit-settings.simultaneous-file-limit': 'Simultaneous file limit',
    'limit-settings.simultaneous-file-limit-must-be-between-0-and-32-0-means-no-limi':
      'Simultaneous file limit must be between 0 and 32 (0 means no limit).',
    'limit-settings.simultaneous-file-limit-saved': 'Simultaneous file limit saved.',
    'limit-settings.simultaneous-outgoing-file-limit': 'Simultaneous outgoing files',
    'limit-settings.simultaneous-outgoing-file-limit-description':
      'Maximum number of outgoing file copies sent at once. Excess tasks wait for a slot. 0 means no limit.',
    'limit-settings.simultaneous-outgoing-file-limit-error':
      'Simultaneous outgoing file limit must be between 0 and 32.',
    'limit-settings.simultaneous-outgoing-file-limit-saved': 'Simultaneous outgoing file limit saved.',
    'limit-settings.save-outgoing-file-limit': 'Save simultaneous outgoing file limit',
    'limit-settings.max-file-size-mib': 'Max incoming file size (MiB)',
    'limit-settings.max-file-size-description': 'Files larger than this are rejected. 0 means no limit.',
    'limit-settings.max-file-size-error': 'Max incoming file size must not be negative.',
    'limit-settings.max-file-size-saved': 'Max incoming file size saved.',
    'limit-settings.save-max-file-size': 'Save max incoming file size',
    'limit-settings.upload-policy': 'Upload policy',
    'limit-settings.upload-policy-description':
      'eager uploads before FileOffer; lazy uploads after the recipient accepts.',
    'limit-settings.upload-policy-eager': 'eager',
    'limit-settings.upload-policy-lazy': 'lazy',
    'limit-settings.upload-policy-saved': 'Upload policy changed.',
    'storage-settings.settings-storage': 'SETTINGS · Storage',
    'storage-settings.spool-policy': 'Spool policy',
    'limit-settings.auto-accept-files': 'Auto-accept files',
    'limit-settings.auto-accept-files-description':
      'When off, incoming files are rejected with "auto accept disabled".',
    'limit-settings.auto-accept-files-saved': 'Auto-accept file setting saved.',
    'limit-settings.the-maximum-number-of-files-received-at-once-extra-files-wait-in':
      'The maximum number of files received at once. Extra files wait in a queue and are received in order as earlier files finish. 0 means no limit.',
    'limit-settings.unit-days': 'days',
    'limit-settings.unit-days_one': 'day',
    'limit-settings.unit-days_other': 'days',
    'limit-settings.unit-files': 'files',
    'limit-settings.unit-files_one': 'file',
    'limit-settings.unit-files_other': 'files',
    'limit-settings.unit-items': 'items',
    'limit-settings.unit-items_one': 'item',
    'limit-settings.unit-items_other': 'items',
    'limit-settings.unit-minutes': 'minutes',
    'limit-settings.unit-minutes_one': 'minute',
    'limit-settings.unit-minutes_other': 'minutes',
    'limit-settings.unit-retries': 'retries',
    'limit-settings.unit-retries_one': 'retry',
    'limit-settings.unit-retries_other': 'retries',
    'limit-settings.unit-hours': 'hours',
    'limit-settings.unit-hours_one': 'hour',
    'limit-settings.unit-hours_other': 'hours',
    'notification-settings.checking-notification-access': 'Checking notification access',
    'notification-settings.enable-notification-access': 'Enable notification access',
    'notification-settings.manage-notification-access': 'Manage notification access',
    'notification-settings.notification-content-is-never-written-to-server-logs-the-system':
      'Notification content is never written to server logs. The system manages notification access; you can open system settings from here at any time to change it.',
    'notification-settings.notification-sync-is-off': 'Notification sync is off',
    'notification-settings.notification-sync-is-on': 'Notification sync is on',
    'notification-settings.notify-notification-sync': 'NOTIFY · Notification sync',
    'notification-settings.settings-notification-sync': 'SETTINGS · Notification sync',
    'notification-settings.when-enabled-notifications-received-on-the-phone-are-encrypted-a':
      'When enabled, notifications received on the phone are encrypted and synced to other paired devices; notifications that support replying can be replied to on the desktop.',
    'permission-settings.allow-receiving': 'Allow receiving {0}',
    'permission-settings.allow-sending': 'Allow sending {0}',
    'permission-settings.allowed': 'Allowed',
    'permission-settings.off': 'Off',
    'permission-settings.receive': 'Receive',
    'permission-settings.sending-requires-this-device-to-allow-sending-and-the-other-devi':
      "Sending requires this device to allow sending and the other device to allow receiving; receiving is controlled only by this device's own switch. Changes are saved immediately and synced to the other device when a server or LAN connection is available.",
    'permission-settings.settings-sync-permissions': 'SETTINGS · Sync permissions',
    'permission-settings.text': '{1}: {0} · {2}.',
    'permission-settings.these-are-global-settings-applied-to-all-paired-devices-on-this':
      'These are global defaults for every paired device on this phone. You can allow sending and receiving by content type; a device’s own settings under Device details → Content permissions take precedence over these defaults.',
    'server-settings.after-a-disconnection-auto-reconnect-intervals-increase-graduall':
      'After a disconnection, auto-reconnect intervals increase gradually, up to 5 minutes. You can pause auto-reconnect if the server stays unavailable; paired devices on the same LAN can still sync directly.',
    'server-settings.after-leaving-this-device-will-stop-syncing-with-the-current-ser':
      'After leaving, this device will stop syncing with the current server device network. Received history stays on this device, and LAN direct connections are unaffected. You can join another server device network later.',
    'server-settings.auto-reconnect-pause-duration': 'Auto-reconnect pause duration',
    'server-settings.auto-reconnect-paused': 'Auto-reconnect paused',
    'server-settings.auto-reconnect-paused-for': 'Auto-reconnect paused for {0}.',
    'server-settings.auto-reconnect-resumed': 'Auto-reconnect resumed.',
    'server-settings.close-pairing-code': 'Close pairing code',
    'server-settings.connect-to-the-server-to-generate-a-server-invite-local-use-is-u':
      'Connect to the server to generate a server invite. Local use is unaffected.',
    'server-settings.copied': 'Copied',
    'server-settings.copy-pairing-code': 'Copy pairing code',
    'server-settings.generate-pairing-code': 'Generate pairing code',
    'server-settings.hours': '{0} hours',
    'server-settings.hours_one': '{0} hour',
    'server-settings.hours_other': '{0} hours',
    'server-settings.lan-direct-connections-are-unaffected': ', LAN direct connections are unaffected.',
    'server-settings.leave': 'Leave',
    'server-settings.leave-server-device-network': 'Leave server device network',
    'server-settings.leave-server-device-network-2': 'Leave server device network?',
    'server-settings.left-the-server-device-network-lan-direct-connections-are-unaffe':
      'Left the server device network. LAN direct connections are unaffected.',
    'server-settings.manage-member-invitations-for-the-current-server-here-on-the-new':
      'Manage member invitations for the current server here: on the new device, open “Devices → Server connection”, scan the code or paste the pairing code to join the current server, then check the 6-digit verification code. To sync directly with nearby devices, use “LAN pairing”.',
    'server-settings.manage-server-remote-access-device-invitations-auto-reconnect-an':
      'Manage server remote access, device invitations, auto-reconnect, and sign-out.',
    'server-settings.minutes': '{0} minutes',
    'server-settings.minutes_one': '{0} minute',
    'server-settings.minutes_other': '{0} minutes',
    'server-settings.n-1-hour': '1 hour',
    'server-settings.n-15-minutes': '15 minutes',
    'server-settings.n-24-hours': '24 hours',
    'server-settings.n-30-minutes': '30 minutes',
    'server-settings.n-4-hours': '4 hours',
    'server-settings.n-5-minutes': '5 minutes',
    'server-settings.offline-reconnect': 'Offline reconnect',
    'server-settings.once-connected-to-a-server-you-can-generate-device-invitations-m':
      'Once connected to a server, you can generate device invitations, manage auto-reconnect, and leave the server device network here.',
    'server-settings.pairing-qr-code': 'Pairing QR code',
    'server-settings.pause-auto-reconnect': 'Pause auto-reconnect',
    'server-settings.reconnect-auto-reconnect': 'RECONNECT · Auto-reconnect',
    'server-settings.reconnect-now': 'Reconnect now',
    'server-settings.regenerate-pairing-code': 'Regenerate pairing code',
    'server-settings.resume-auto-reconnect': 'Resume auto-reconnect',
    'server-settings.server-device-management': 'Server device management',
    'server-settings.server-remote-server-access': 'SERVER · Remote server access',
    'server-settings.server-server-device-management': 'SERVER · Server device management',
    'server-settings.settings-server': 'SETTINGS · Server',
    'server-settings.sync-is-paused-resume-sync-in-overview-first': 'Sync is paused. Resume sync in Overview first.',
    'server-settings.sync-is-paused-resume-sync-in-overview-first-2': 'Sync is paused. Resume sync in Overview first.',
    'server-settings.the-pairing-code-has-expired-tap-generate-new-pairing-code':
      'The pairing code has expired. Tap “Generate new pairing code”.',
    'server-settings.the-pairing-code-is-kept-on-this-device-for-5-minutes-only-and-c':
      'The pairing code is kept on this device for 5 minutes only and can be used once. Generate a separate code for each new device. After pairing, the new device appears in the joined devices list and is registered automatically when the server recovers.',
    'server-settings.to': 'to',
    'server-settings.waiting-for-a-new-device-to-connect-with-a-pairing-code':
      'Waiting for a new device to connect with a pairing code…',
    'settings-menu.checking': 'Checking',
    'settings-menu.content-permissions': 'Content & permissions',
    'settings-menu.global-sending-types': 'Sending {0}/{1}',
    'settings-menu.manage-this-device-sync-content-permissions-and-runtime-preferen':
      'Manage this device, sync, content permissions, and runtime preferences.',
    'settings-menu.necto-mobile-tying-your-devices-together': 'Necto Mobile · Tying your devices together.',
    'settings-menu.other': 'Other',
    'settings-menu.reading': 'Reading',
    'settings-menu.receive-files-at-once-auto-apply-for-min': 'Receive {0} files at once · Auto-apply for {1} min',
    'settings-menu.receive-files-at-once': 'Receives {0} files at once',
    'settings-menu.receiving-types': ' · Receiving {0}/{1}',
    'settings-menu.settings-settings': 'SETTINGS · Settings',
    'settings-menu.sync-toggle-lan-direct-connection-and-reconnect-catch-up':
      'Sync toggle, LAN direct connection, and reconnect catch-up',
    'settings-menu.syncing': 'Syncing',
    'settings-menu.tap-a-category-to-view-or-change-settings-saved-changes-apply-im':
      'Tap a category to view or change settings; saved changes apply immediately to this device.',
    'settings-menu.theme-language': '{0} · {1}',
    'settings-menu.this-device-connections': 'This device & connections',
    'sync-settings.active-now': ' · Active now',
    'sync-settings.actual-listening-port-udp': 'Actual listening port: UDP {0}.',
    'sync-settings.after-reconnecting-missed-content-will-be-caught-up':
      'After reconnecting, missed content will be caught up.',
    'sync-settings.after-reconnecting-queued-items-from-offline-periods-will-be-dec':
      'After reconnecting, queued items from offline periods will be declined, and senders will see Declined.',
    'sync-settings.allow-lan-direct-connection-on-network': 'Allow LAN direct connection on network {0}',
    'sync-settings.allowed-networks': 'Allowed networks',
    'sync-settings.applying': 'Applying…',
    'sync-settings.catch-up-on-missed-content': 'Catch up on missed content',
    'sync-settings.catch-up-reconnect-catch-up': 'CATCH-UP · Reconnect catch-up',
    'sync-settings.disable-catch-up': 'Disable catch-up',
    'sync-settings.enable-catch-up': 'Enable catch-up',
    'sync-settings.lan-direct-connection-is-off-server-connections-are-unaffected':
      'LAN direct connection is off. Server connections are unaffected.',
    'sync-settings.lan-direct-connection-is-on': 'LAN direct connection is on.',
    'sync-settings.lan-lan-direct': 'LAN · LAN direct',
    'sync-settings.lan-mode': 'LAN direct',
    'sync-settings.manage-sync-switches-lan-direct-connections-and-reconnect-catch':
      'Manage sync switches, LAN direct connections, and reconnect catch-up. Server access, device invitations, and auto-reconnect are under “Server”.',
    'sync-settings.no-address-yet': 'No address yet',
    'sync-settings.no-network-is-available-or-this-version-cant-read-the-network-li':
      "No network is available, or this version can't read the network list.",
    'sync-settings.not-listening-on-a-lan-port-right-now': 'Not listening on a LAN port right now.',
    'sync-settings.not-listening-short': 'Not listening',
    'sync-settings.pause-duration': 'Pause duration',
    'sync-settings.pause-for-1-hour': '1 hour',
    'sync-settings.pause-for-15-minutes': '15 minutes',
    'sync-settings.pause-for-24-hours': '24 hours',
    'sync-settings.pause-for-30-minutes': '30 minutes',
    'sync-settings.pause-for-4-hours': '4 hours',
    'sync-settings.pause-for-5-minutes': '5 minutes',
    'sync-settings.pause-until-manually-resumed': 'Until manually resumed',
    'sync-settings.sync-resumes-automatically-at': 'Sync resumes automatically at {0}.',
    'sync-settings.saving': 'Saving…',
    'sync-settings.settings-sync-lan': 'SETTINGS · Sync & LAN',
    'sync-settings.sync-is-paused-saved-history-remains-on-this-phone':
      'Sync is paused. Saved history remains on this phone.',
    'sync-settings.sync-resumed': 'Sync resumed.',
    'sync-settings.sync-switch': 'Sync',
    'sync-settings.sync-this-device-sync': 'SYNC · This device sync',
    'sync-settings.the-checked-list-and-port-are-live-values-your-selections-are-ke':
      'The checked list and port are live values; your selections are kept while the network is unavailable.',
    'sync-settings.turn-off-lan': 'Turn off LAN',
    'sync-settings.turn-on-lan': 'Turn on LAN',
    'sync-settings.waiting-for-this-network': 'Waiting for this network',
    'sync-settings.when-enabled-lan-connections-and-pairing-are-used-only-on-the-ne':
      'When enabled, LAN connections and pairing are used only on the networks you check; when disabled, the server path remains available. Android usually has only one active network at a time, and the system only allows listening on the active network.',
    'sync-settings.when-enabled-reconnecting-to-the-server-or-lan-devices-receives':
      'When enabled, reconnecting to the server or LAN devices receives clipboard content and files created while offline. When disabled, this backlog is declined before the content is downloaded, and the sender shows “Declined” as well.',
    'sync-settings.while-paused-no-new-content-is-sent-or-received-existing-history':
      'While paused, no new content is sent or received; existing history on this phone is unaffected. After you resume, content from the offline period will be caught up.',
  },
  services: {
    'runtime.auto-reconnect-pause-duration-must-be-between-1-minute-and-7-day':
      'Auto-reconnect pause duration must be between 1 minute and 7 days.',
    'runtime.auto-reconnect-paused-lan-direct-connections-are-still-available':
      'Auto-reconnect paused. LAN direct connections are still available.',
    'runtime.cannot-remove-this-device': 'Cannot remove this device',
    'runtime.cant-connect-to-the-server-right-now-make-sure-the-server-is-on':
      "Can't connect to the server right now. Make sure the server is on and running the Necto service. Necto will retry automatically.",
    'runtime.cant-reach-the-server-check-the-server-address-and-your-network':
      "Can't reach the server. Check the server address and your network connection. Necto will retry automatically.",
    'runtime.cant-reply-to-this-notification-the-original-notification-is-gon':
      "Can't reply to this notification: the original notification is gone or direct replies aren't supported.",
    'runtime.clipboard-content-is-empty': 'Clipboard content is empty.',
    'runtime.clipboard-is-empty': 'Clipboard is empty.',
    'runtime.no-paired-device-can-receive-this-content-right-now':
      'No paired device can receive this content right now.',
    'runtime.only-a-local-clipboard-record-can-be-confirmed-sent':
      'Only clipboard history records can be confirmed for sending.',
    'runtime.only-a-record-created-on-this-device-can-be-confirmed-sent':
      'Only records created on this device can be confirmed for sending.',
    'runtime.this-clipboard-record-cant-be-resent': 'This clipboard record cannot be sent again.',
    'runtime.this-clipboard-record-has-no-inline-content-to-send':
      'This clipboard record has no inline content to send.',
    'runtime.this-clipboard-record-is-too-large-to-confirm-send-directly':
      'This clipboard record is larger than 256 KiB and cannot be confirmed for direct sending.',
    'runtime.connect-to-the-server-to-leave-the-server-device-network-check-y':
      'Connect to the server to leave the server device network. Check your connection and try again.',
    'runtime.connect-to-the-server-to-remove-server-access-check-your-connect':
      'Connect to the server to remove server access. Check your connection and try again.',
    'runtime.connecting': 'Connecting…',
    'runtime.pause-duration-must-be-between-1-minute-and-7-days': 'Pause duration must be between 1 minute and 7 days.',
    'runtime.retention-days-must-be-between-0-and-3650':
      'Retention days must be between 0 and 3650 (0 means no limit).',
    'runtime.retention-items-must-be-between-0-and-50000': 'Item limit must be between 0 and 50000 (0 means no limit).',
    'runtime.the-device-name-cant-be-empty': 'The device name cannot be empty.',
    'runtime.the-device-name-cant-contain-control-characters': 'The device name cannot contain control characters.',
    'runtime.the-device-name-cant-exceed-120-characters': 'The device name cannot exceed 120 characters.',
    'runtime.could-not-accept-a-local-direct-connection-check-your-network-an':
      'Could not accept a local direct connection. Check your network and try again.',
    'runtime.couldnt-generate-the-native-share-file-descriptor': "Couldn't generate the native share file descriptor.",
    'runtime.couldnt-read-native-share-chunks': "Couldn't read native share chunks.",
    'runtime.couldnt-read-the-shared-file-completely-please-share-it-again':
      "Couldn't read the shared file completely. Please share it again.",
    'runtime.couldnt-send-the-notification-reply-please-try-again-later':
      "Couldn't send the notification reply. Please try again later.",
    'runtime.couldnt-set-up-lan-pairing-make-sure-this-device-has-finished-in':
      "Couldn't set up LAN pairing. Make sure this device has finished initializing.",
    'runtime.couldnt-verify-the-servers-identity-make-sure-youre-connecting-t':
      "Couldn't verify the server's identity. Make sure you're connecting to a paired server.",
    'runtime.couldnt-write-to-clipboard': "Couldn't write to clipboard.",
    'runtime.couldnt-write-to-the-system-clipboard-please-try-again-later':
      "Couldn't write to the system clipboard. Please try again later.",
    'runtime.deleted-on-this-device-but-other-devices-couldnt-be-notified':
      "Deleted on this device, but other devices couldn't be notified.",
    'runtime.device-information-hasnt-finished-syncing-please-try-again-later':
      "Device information hasn't finished syncing. Please try again later.",
    'runtime.file-item-has-mismatched-content-id': 'File item has mismatched content_id.',
    'runtime.invalid-device-id': 'Invalid device ID',
    'runtime.invalid-server-address-format': 'Invalid server address format',
    'runtime.lan-pairing-supports-at-most-two-devices': 'LAN pairing supports at most two devices',
    'runtime.local-direct-connection-error-try-again-later': 'Local direct connection error. Try again later.',
    'runtime.local-direct-listener-failed-check-your-network-and-try-again':
      'Local direct listener failed. Check your network and try again.',
    'runtime.local-direct-session-failed-try-again-later': 'Local direct session failed. Try again later.',
    'runtime.local-network-discovery-failed-check-your-wi-fi-and-try-again':
      'Local network discovery failed. Check your Wi-Fi and try again.',
    'runtime.necto-phone': 'Necto Phone',
    'runtime.no-devices-allow-receiving-files-allow-files-in-sync-permissions':
      'No devices allow receiving files. Allow files in Sync permissions.',
    'runtime.no-paired-device-allows-both-sending-and-receiving-this-content-type':
      'No paired device allows both sending and receiving {0}. Check Settings → Sync permissions and each device’s Content permissions.',
    'runtime.no-paired-device-allows-receiving-this-content-type':
      'No paired device allows receiving {0}. Allow “Receive {0}” in the other device’s Content permissions.',
    'runtime.this-device-has-not-allowed-sending-this-content-type':
      'This device has not allowed sending {0} to a paired device. Allow “Send {0}” in Settings → Sync permissions or in that device’s Content permissions.',
    'runtime.no-local-direct-connection-address-is-configured-for-the-server':
      'No local direct connection address is configured for the server.',
    'runtime.no-usable-device-network-key-on-this-device-yet': 'No usable device network key on this device yet.',
    'runtime.not-connected-to-a-server-and-no-paired-lan-devices-were-found':
      'Not connected to a server, and no paired LAN devices were found.',
    'runtime.not-connected-to-the-server-and-no-paired-lan-devices-were-found':
      'Not connected to the server, and no paired LAN devices were found. Make sure the other device is paired, has Necto open, and is on the same Wi-Fi as this phone. You can scan for LAN devices on the Devices page.',
    'runtime.not-paired': 'Not paired',
    'runtime.notification-sync-failed-please-try-again-later': 'Notification sync failed. Please try again later.',
    'runtime.offline': 'Offline',
    'runtime.pair-first': 'Pair first.',
    'runtime.pair-first-or-wait-for-necto-to-finish-initializing':
      'Pair first, or wait for Necto to finish initializing.',
    'runtime.pair-first-then-generate-a-pairing-code': 'Pair first, then generate a pairing code.',
    'runtime.pair-first-then-invite-a-new-device': 'Pair first, then invite a new device.',
    'runtime.pair-first-then-pause-auto-reconnect': 'Pair first, then pause auto-reconnect.',
    'runtime.paired-starting-sync': 'Paired. Starting sync.',
    'runtime.paired-the-lan-device-network-is-ready': 'Paired. The LAN device network is ready.',
    'runtime.pin-saved-on-this-device-but-it-couldnt-be-synced-to-other-devic':
      "Pin saved on this device, but it couldn't be synced to other devices.",
    'runtime.server-connection-lost-necto-will-retry-automatically-saved-hist':
      'Server connection lost. Necto will retry automatically. Saved history stays on this device.',
    'runtime.share-cancelled': 'Share cancelled.',
    'runtime.file-sent-to-device': 'Sent to {0}.',
    'runtime.file-send-cancelled-for-device': 'Cancelled sending to {0}.',
    'runtime.the-recipient-declined-the-file-from-device': 'The recipient declined this file.',
    'runtime.the-recipient-declined-the-file': 'The recipient declined this file.',
    'runtime.the-recipient-cancelled-the-file': 'The recipient cancelled the file transfer.',
    'runtime.file-declined': 'File declined.',
    'runtime.the-sender-cancelled-the-file': 'The sender cancelled the transfer.',
    'runtime.file-share-retry-limit-reached': 'Maximum retry count ({0}) reached. The file could not be sent.',
    'runtime.share-send-failed-try-again-later': 'Share send failed. Try again later.',
    'runtime.some-devices-are-temporarily-unreachable-the-file-is-kept-the-re':
      'Some devices are temporarily unreachable. The file is kept; the remaining devices will be retried automatically later.',
    'runtime.some-devices-are-unreachable-for-now-the-file-is-kept-the-remain':
      'Some devices are unreachable for now. The file is kept; the remaining devices will be retried automatically later.',
    'runtime.some-devices-havent-received-the-file-copies-yet-try-again-later':
      "Some devices haven't received the file copies yet. Try again later.",
    'runtime.sync-is-paused-resume-sync-before-generating-a-pairing-code':
      'Sync is paused. Resume sync before generating a pairing code.',
    'runtime.sync-is-paused-resume-sync-before-inviting-a-new-device':
      'Sync is paused. Resume sync before inviting a new device.',
    'runtime.sync-is-paused-resume-sync-before-pairing': 'Sync is paused. Resume sync before pairing.',
    'runtime.sync-is-paused-resume-sync-before-sending': 'Sync is paused. Resume sync before sending.',
    'runtime.tap-scan-in-the-top-right-corner-or-tap-a-nearby-device-to-start':
      'Tap “Scan” in the top right corner, or tap a nearby device to start LAN pairing.',
    'runtime.text-exceeds-256-kib-and-can-only-be-sent-as-a-file-but-no-sendi':
      'Text exceeds 256 KiB and can only be sent as a file, but no sending route is currently available.',
    'runtime.that-device-cant-receive-files-extra-long-text-can-only-be-sent':
      "That device can't receive files; extra-long text can only be sent as a file.",
    'runtime.that-device-cant-receive-this-content-type-or-sending-is-turned':
      "That device can't receive this content type, or sending is turned off in “Sync permissions” on this device.",
    'runtime.that-device-is-not-in-the-current-device-network': 'That device is not in the current device network.',
    'runtime.that-device-is-not-in-the-server-device-network': 'That device is not in the server device network.',
    'runtime.that-device-isnt-connected-over-lan': "That device isn't connected over LAN.",
    'runtime.the-device-was-not-found-on-the-local-network': 'The device was not found on the local network.',
    'runtime.the-new-device-declined-to-join-this-pairing-code-is-no-longer-v':
      'The new device declined to join. This pairing code is no longer valid. Generate a new pairing code.',
    'runtime.the-new-device-joined-and-is-now-paired-you-can-send-it-clipboar':
      'The new device joined and is now paired. You can send it clipboard content and files.',
    'runtime.the-other-device-declined-the-pairing-request': 'The other device declined the pairing request.',
    'runtime.the-other-device-didnt-confirm-the-pairing-request-try-again-lat':
      "The other device didn't confirm the pairing request. Try again later.",
    'runtime.the-other-device-has-already-joined-the-device-network-no-need-t':
      'The other device has already joined the device network; no need to invite it again.',
    'runtime.the-other-device-has-already-joined-the-device-network-no-need-t-2':
      'The other device has already joined the device network; no need to pair again.',
    'runtime.the-other-device-has-removed-lan-pairing-with-this-device':
      'The other device has removed LAN pairing with this device.',
    'runtime.the-pairing-code-returned-by-the-other-device-is-invalid':
      'The pairing code returned by the other device is invalid.',
    'runtime.the-server-address-must-use-http-s-or-ws-s': 'The server address must use http(s) or ws(s)',
    'runtime.the-file-is-too-large-for-the-receiving-device': 'The file is too large for the receiving device to save.',
    'runtime.the-receiving-device-cant-receive-files': "The receiving device doesn't support receiving files.",
    'runtime.the-receiving-device-didnt-accept-the-file':
      "The receiving device didn't accept the file. Check its content permissions or file size limit.",
    'runtime.the-receiving-device-doesnt-support-this-file': "The receiving device doesn't support this file.",
    'runtime.the-server-is-offline-and-shared-content-cant-be-sent-over-lan-r':
      "The server is offline, and shared content can't be sent over LAN right now. Make sure the server is online, or another paired Necto device is open and connected to the same Wi-Fi as this phone.",
    'runtime.the-shared-files-content-has-changed-share-it-again':
      "The shared file's content has changed. Share it again.",
    'runtime.theres-no-content-in-the-clipboard-to-send': "There's no content in the clipboard to send.",
    'runtime.theres-no-text-to-copy': "There's no text to copy.",
    'runtime.this-device-doesnt-support-lan-pairing': "This device doesn't support LAN pairing.",
    'runtime.this-device-doesnt-support-this-connection-method-update-necto':
      "This device doesn't support this connection method. Update Necto.",
    'runtime.this-device-has-already-joined-a-server-device-network-leave-the':
      'This device has already joined a server device network. Leave the current server device network before joining another device network.',
    'runtime.this-device-hasnt-finished-initializing-please-try-again-later':
      "This device hasn't finished initializing. Please try again later.",
    'runtime.this-lan-pairing-already-has-two-devices-scan-a-different-lan-de':
      'This LAN pairing already has two devices. Scan a different LAN device.',
    'runtime.this-version-doesnt-support-formatted-clipboard-content-update-n':
      "This version doesn't support formatted clipboard content. Update Necto.",
    'runtime.this-version-doesnt-support-native-share-encoding-update-necto':
      "This version doesn't support native share encoding. Update Necto.",
    'runtime.this-version-doesnt-support-showing-qr-codes-update-necto':
      "This version doesn't support showing QR codes. Update Necto.",
    'runtime.timed-out-connecting-to-the-other-device-make-sure-necto-is-open':
      "Timed out connecting to the other device. Make sure Necto is open on it and that it's on the same LAN as this device.",
    'runtime.timed-out-connecting-to-the-server-make-sure-the-server-is-runni':
      'Timed out connecting to the server. Make sure the server is running and check your network. Necto will retry automatically.',
    'runtime.timed-out-waiting-for-the-other-device-to-confirm-the-pairing-re':
      'Timed out waiting for the other device to confirm the pairing request.',
    'runtime.unknown-content-type': 'Unknown content type',
    'runtime.unpinning-was-saved-on-this-device-but-couldnt-be-synced-to-othe':
      "Unpinning was saved on this device but couldn't be synced to other devices.",
    'runtime.view-file-records-on-the-file-history-page': 'View file records on the File history page.',
    'runtime.youre-not-connected-to-a-server-connect-first-to-generate-an-inv':
      "You're not connected to a server. Connect first to generate an invitation pairing code.",
    'runtime.youre-not-connected-to-a-server-to-pair-with-a-nearby-device-sca':
      "You're not connected to a server. To pair with a nearby device, scan for nearby devices or show this device's QR code for the other device to scan.",
    'runtime.youre-not-in-a-server-device-network-right-now': "You're not in a server device network right now.",
  },
  'pages-tasks': {
    'index.eyebrow': 'TASKS · TASK MANAGER',
    'index.title': 'Task manager',
    'index.description': 'View active, retrying, and finished sync tasks.',
    'index.status-filter': 'Filter by status',
    'index.filter-active': 'In progress',
    'index.filter-retrying': 'Waiting to retry',
    'index.filter-completed': 'Completed',
    'index.filter-failed': 'Not delivered',
    'index.filter-cancelled': 'Cancelled',
    'index.visible-summary': 'Showing {0} of {1} tasks',
    'index.no-tasks': 'No sync tasks in this filter.',
    'index.no-tasks-description': 'Choose another status, or go back to content to view records.',
    'index.retry-count': 'Retried {0}/{1} times',
    'index.all-devices': 'All devices',
    'index.to-target': 'To {0}',
    'index.last-sent': 'Last sent {0}',
    'index.next-send': 'Next send {0}',
    'index.task-progress': '{0} / {1} transferred',
    'index.receiving': 'Receiving',
  },
  utils: {
    'device-names.from': 'From {0}',
    'device-names.from-this-device-to-other-devices': 'From this device to other devices',
    'device-names.other-devices': 'Other devices',
    'device-names.plain-text': 'Plain text',
    'device-names.this-devices-clipboard': "This device's clipboard",
    'device-names.unknown-device': 'Unknown device',
    'device-names.unnamed-device': 'Unnamed device',
    'format.browser': 'Browser',
    'format.lan-connection': 'LAN connection',
    'format.server-access-removed': 'Server access removed',
    'format.starting': 'Starting',
    'format.text': '{0}/{1}, {2}',
    'format.this-device-only': 'This device only',
    'format.today': 'Today {0}',
  },
};
