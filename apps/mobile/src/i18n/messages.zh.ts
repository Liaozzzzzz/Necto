/**
 * Simplified Chinese resource bundle, structured as i18next namespaces.
 *
 * Keys inside a namespace are flat (keySeparator is disabled) and may
 * contain dots. Plural forms use the standard i18next `_one` / `_other`
 * suffixes.
 */
export const zhResources: Record<string, Record<string, string>> = {
  common: {
    'about-necto': '关于 Necto',
    allow: '允许',
    'appearance-language': '外观与语言',
    back: '返回',
    'back-to-content': '返回内容',
    'back-to-clipboard': '返回剪贴板',
    'background-operation': '后台运行',
    cancel: '取消',
    clipboard: '剪贴板',
    'clipboard-clipboard': 'CLIPBOARD · 剪贴板',
    'clipboard-content': '剪贴板内容',
    close: '关闭',
    color: '颜色',
    'confirm-delete': '确认删除',
    connected: '已连接',
    connecting: '连接中',
    content: '内容',
    'content-content': 'CONTENT · 内容',
    'content-to-send': '发送内容',
    'content-types': '内容类别',
    copy: '复制',
    'copy-this-entry-to-the-clipboard': '复制这条记录到剪贴板',
    copying: '复制中…',
    'current-clipboard-content-synced': '已同步当前剪贴板内容。',
    delete: '删除',
    'delete-this-record': '删除这条记录',
    'delete-this-record-2': '删除这条记录？',
    deleting: '删除中…',
    html: 'HTML',
    details: '详情',
    device: '设备 {0}',
    'device-id': '设备 ID',
    devices: '设备',
    empty: '（空）',
    'expired-generate-a-new-one': '已过期，请重新生成',
    'expires-in': '{0}:{1} 后失效',
    files: '文件',
    'files-clipboard': '文件与剪贴板',
    'files-files': 'FILES · 文件',
    generating: '正在生成…',
    'html-clipboard': 'HTML 剪贴板',
    images: '图片',
    'it-will-be-removed-from-this-devices-clipboard-history-and-cant':
      '删除后将从本机剪贴板记录中移除，且无法恢复。',
    link: '链接',
    'may-sleep': '可能休眠',
    'new-device-is-pairing-check-the-6-digit-verification-code':
      '新设备「{0}」正在配对，请核对 6 位验证码。',
    'no-limit': '无限制',
    'notification-sync': '通知同步',
    off: '未开启',
    offline: '离线',
    on: '已开启',
    online: '在线',
    overview: '总览',
    pair: '配对',
    pairing: '正在配对…',
    'pause-sync': '暂停同步',
    paused: '已暂停',
    pausing: '正在暂停…',
    'phone-notifications-sync-encrypted-to-other-devices':
      '手机通知会加密同步到其他设备',
    pin: '置顶',
    'pin-this-record': '置顶这条记录',
    pine: '晨光',
    pinned: '已置顶',
    'png-image': 'PNG 图片',
    processing: '处理中…',
    'resume-sync': '恢复同步',
    resuming: '正在恢复…',
    'rich-text': '富文本',
    'rtf-clipboard': 'RTF 剪贴板',
    scan: '扫码',
    'scan-again': '重新扫描',
    scanning: '扫描中…',
    send: '发送',
    server: '服务器',
    share: '分享',
    'server-remote-access': '服务器远程接入',
    settings: '设置',
    'simplified-chinese': '简体中文',
    size: '大小',
    'sync-lan': '同步与局域网',
    'sync-paused': '同步已暂停',
    'sync-permissions': '同步权限',
    'system-sleep-may-delay-incoming-messages': '系统休眠可能延后接收消息',
    text: '文本',
    'text-2': '文字',
    'the-scanned-content-is-not-a-valid-necto-pairing-code':
      '扫描到的内容不是有效的 Necto 配对码。',
    'sensitive-content-saved-locally':
      '这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。',
    'the-system-marked-this-clipboard-content-as-sensitive-so-it-was':
      '系统将这条剪贴板内容标记为敏感，已跳过。',
    'this-device': '本机',
    'this-feature-isnt-available-yet-update-necto':
      '此功能暂不可用，请更新 Necto。',
    'this-phone': '这台手机',
    'this-phone-was-removed-from-the-device-network-and-its-server-co':
      '这台手机已从设备网络中移除，与服务器的连接已断开。请联系管理员重新获取配对码后再连接。',
    'unnamed-file': '未命名文件',
    unpin: '取消置顶',
    'unpin-this-entry': '取消置顶这条记录',
    updating: '正在更新…',
    'view-verification-code': '查看验证码',
  },
  components: {
    'app-toast.index.dismiss': '关闭提示',
    'clipboard-sync-dialog.index.content-was-found-in-the-clipboard-that-isnt-in-recent-history-y':
      '检测到剪贴板里有尚未出现在最近记录中的内容。同步后会发送给同一设备网络的其他设备，并保存在剪贴板记录里。',
    'clipboard-sync-dialog.index.dont-sync': '暂不同步',
    'clipboard-sync-dialog.index.if-you-choose-dont-sync-this-device-will-remember-this-content-a':
      '选择「暂不同步」后，本机会记住这条内容，之后不再弹窗；仍可在「内容」页手动发送。',
    'clipboard-sync-dialog.index.remember-this-content-on-this-device-and-dont-prompt-again':
      '本机记住这条内容，之后不再弹窗提示',
    'clipboard-sync-dialog.index.sync-current-clipboard': '同步当前剪贴板？',
    'clipboard-sync-dialog.index.sync-to-other-devices': '同步到其他设备',
    'clipboard-sync-dialog.index.syncing': '正在同步…',
    'direction-tag.index.received': '接收',
    'number-input.index.decrease': '减少{0}',
    'number-input.index.increase': '增加{0}',
    'pair-request-dialog.index.allow-pairing': '允许配对',
    'pair-request-dialog.index.allow-this-device-to-pair': '允许这台设备配对',
    'pair-request-dialog.index.allow-this-device-to-pair-2':
      '允许这台设备配对？',
    'pair-request-dialog.index.decline': '拒绝',
    'pair-request-dialog.index.decline-pairing-request': '拒绝配对请求',
    'pair-request-dialog.index.its-requesting-to-join-your-device-network-over-lan-allow-it-onl':
      '它请求从局域网加入你的设备网络。只有你认识这台设备时才允许；请先核对下面的设备 ID。 允许后它还会显示一组验证码，需要再次核对。',
    'pair-request-dialog.index.pairing-lan-pairing': 'PAIRING · 局域网配对',
    'sas-dialog.index.check-the-new-devices-verification-code':
      '请核对新设备的验证码',
    'sas-dialog.index.check-the-verification-code-on-the-other-device':
      '核对另一台设备上的验证码',
    'sas-dialog.index.confirm': '确认',
    'sas-dialog.index.invitation-from': '来自 {0} 的邀请',
    'sas-dialog.index.join-the-device-network': '加入「{0}」的设备网络',
    'sas-dialog.index.n-6-digit-verification-code': '6 位验证码',
    'sas-dialog.index.n-6-digit-verification-code-2': '6 位验证码 {0}',
    'sas-dialog.index.new-device-wants-to-join-this-device-network-make-sure-the-6-dig':
      '新设备 {0} 请求加入这个设备网络。请确认它显示的 6 位验证码与下方一致。',
    'sas-dialog.index.one-time-verification-code': '一次性验证码',
    'sas-dialog.index.security-security-check': 'SECURITY · 安全验证',
    'sas-dialog.index.the-desktop-app-shows-the-same-numbers-if-they-match-tap-confirm':
      '电脑端也会显示这组数字；核对一致后点“确认”。',
    'sas-dialog.index.they-dont-match-cancel': '不一致，取消',
    'sas-dialog.index.they-match-confirm': '确认一致',
    'sas-dialog.index.this-phone-is-joining-the-device-network-make-sure-the-6-digit-c':
      '这台手机正在加入设备网络。请确认另一台设备上显示的 6 位验证码与下方完全一致；不一致时请取消，以免连到错误的设备。',
    'select.index.close-dropdown-menu': '关闭下拉菜单',
    'select.index.select': '请选择',
    'share-progress-banner.index.cancel-share': '取消分享',
    'share-progress-banner.index.cancelling': '正在取消…',
    'share-progress-banner.index.cancelling-share': '正在取消分享',
    'share-progress-banner.index.file-uploaded-waiting-for-the-recipient-to-accept':
      '文件已上传，正在等待对方确认接收…',
    'share-progress-banner.index.preparing': '准备中',
    'share-progress-banner.index.preparing-files-you-can-use-other-pages-while-sending':
      '{0} · 正在准备文件，发送时可继续使用其他页面',
    'share-progress-banner.index.sending': '正在发送 {0}',
    'share-progress-banner.index.sent-waiting-for-confirmation':
      '已发送 {0}，等待对方确认',
    'share-progress-banner.index.sharing-sending-share': 'SHARING · 分享发送中',
    'share-progress-banner.index.sharing-waiting-for-confirmation':
      'SHARING · 等待对方确认',
    'share-progress-banner.index.you-can-use-other-pages-while-sending':
      '{0} / {1} · 发送时可继续使用其他页面',
    'share-progress-banner.index.waiting': '待发送',
    'share-progress-banner.index.sending-now': '发送中',
    'share-progress-banner.index.sending-now-percent': '发送中 {0}%',
    'share-progress-banner.index.delivered': '已送达',
    'share-progress-banner.index.rejected': '已拒绝',
    'share-progress-banner.index.declined': '已拒收',
    'share-progress-banner.index.cancelled': '已取消',
    'share-progress-banner.index.cancel-target': '取消向 {0} 的发送',
    'share-progress-banner.index.send-failed': '发送失败',
    'share-progress-banner.index.delivered-count': '已送达 {0}/{1}',
    'share-progress-banner.index.lan-sending': 'LAN · 局域网发送中',
    'share-progress-banner.index.server-upload-eyebrow':
      'UPLOADING TO SERVER · 上传到服务器',
    'share-progress-banner.index.server-upload-waiting':
      'UPLOADED TO SERVER · 已上传，等待设备接收',
    'share-progress-banner.index.server-upload-target': '本机 → 服务器',
    'share-progress-banner.index.server-upload-waiting-state': '等待设备接收',
    'incoming-file-progress-banner.index.receiving': 'RECEIVING · 接收中',
    'incoming-file-progress-banner.index.saving': 'SAVING · 保存中',
    'incoming-file-progress-banner.index.receiving-file': '正在接收 {0}',
    'incoming-file-progress-banner.index.saving-file': '正在保存 {0}',
    'incoming-file-progress-banner.index.from': '来自 {0}',
    'incoming-file-progress-banner.index.decline': '拒收',
    'incoming-file-progress-banner.index.decline-file': '拒收 {0}',
    'incoming-file-progress-banner.index.source-lan': '局域网',
    'incoming-file-progress-banner.index.source-server': '服务器',
    'status-badge.index.connection-status': '连接状态：{0}',
  },
  constants: {
    'theme.blue': '晴空',
    'theme.calm-mist-blue-paper-with-a-navy-sidebar-suited-to-long-work-ses':
      '清冷晴空纸面与雾蓝强调色，适合长时间专注。',
    'theme.crisp-teal-paper-with-a-deep-teal-primary-clear-information-with':
      '薄荷纸面与深青强调色，清爽安静。',
    'theme.teal': '薄荷',
    'theme.warm-paper-texture-with-pine-accents-nectos-classic-look':
      '晨光奶白纸面、白色卡片与陶土橙点缀，柔和彩块让信息轻盈而有层次。',
    'theme.violet': '紫藤',
    'theme.cocoa': '可可',
    'theme.yuzu': '柚子',
    'theme.lilac-paper-with-a-soft-violet-accent-calm-and-soft':
      '淡紫纸面与紫藤强调色，柔和安静。',
    'theme.latte-paper-with-a-warm-caramel-accent-cozy-and-readable':
      '奶咖纸面与焦糖强调色，温润耐看。',
    'theme.citrus-cream-paper-with-an-olive-gold-accent-fresh-and-distinct':
      '柚子奶白纸面与橄榄金强调色，清爽有个性。',
  },
  hooks: {
    'use-clipboard-history-actions.cleared-unpinned-records':
      '已清空 {0} 条未置顶内容记录。',
    'use-clipboard-history-actions.cleared-unpinned-records_one':
      '已清空 {0} 条未置顶内容记录。',
    'use-clipboard-history-actions.cleared-unpinned-records_other':
      '已清空 {0} 条未置顶内容记录。',
    'use-clipboard-history-actions.clipboard-record-deleted':
      '已删除这条剪贴板记录。',
    'use-clipboard-history-actions.copied-the-files-save-path':
      '已复制文件的保存路径。',
    'use-clipboard-history-actions.copied-to-the-system-clipboard':
      '已复制到系统剪贴板。',
    'use-clipboard-history-actions.sent-this-sensitive-record-once':
      '已确认发送这条敏感记录一次。',
    'use-clipboard-history-actions.sent-this-record-again':
      '已重新发送这条内容。',
    'use-clipboard-history-actions.file-record-deleted-the-file-saved-on-this-device-wont-be-delete':
      '已删除文件记录；本机保存的文件不会被删除。',
    'use-clipboard-history-actions.file-record-pinned': '已置顶文件记录。',
    'use-clipboard-history-actions.file-record-unpinned':
      '已取消置顶文件记录。',
    'use-clipboard-history-actions.pinned': '已置顶。',
    'use-clipboard-history-actions.unpinned': '已取消置顶。',
  },
  'pages-devices': {
    'device-detail.allow-it-to-send': '允许它发来',
    'device-detail.allow-receiving-sync-data-from-this-device':
      '允许接收来自该设备的同步数据',
    'device-detail.allow-sending-clipboard-content-and-files-to-this-device':
      '允许向这台设备发送剪贴板和文件',
    'device-detail.allow-sending-to-this-device': '允许发送到该设备',
    'device-detail.allow-sending-to-this-device-2': '允许向该设备发送',
    'device-detail.allow-this-device-to-send': '允许该设备发来',
    'device-detail.at-least-one-connection-is-available':
      '当前至少有一条可用连接。',
    'device-detail.available-on-lan': '局域网可连接',
    'device-detail.back-to-device-list': '返回设备列表',
    'device-detail.confirm-removal': '确认移除',
    'device-detail.control-sending-to-and-receiving-from-this-device-separately-bel':
      '分开控制是否向这台设备发送内容、是否接收这台设备发来的内容；下面是按内容类别细分的设备级权限。方向总开关一次切换全部类别，任一类别开启时总开关会自动开启。全局默认在“设置 → 同步权限”中调整。',
    'device-detail.device-details': '设备详情',
    'device-detail.devices-device-details': 'DEVICES · 设备详情',
    'device-detail.entries': '{0} 条',
    'device-detail.entries_one': '{0} 条',
    'device-detail.entries_other': '{0} 条',
    'device-detail.it-may-have-been-removed-from-the-device-network-go-back-to-the':
      '它可能已被移出设备网络，请返回设备列表查看其他设备。',
    'device-detail.items': '{0} 个',
    'device-detail.items_one': '{0} 个',
    'device-detail.items_other': '{0} 个',
    'device-detail.lan-pairing-remains-available': '；局域网配对仍保留。',
    'device-detail.lan-pairing-with-removed': '已解除与 {0} 的局域网配对。',
    'device-detail.last-sync': '最近同步',
    'device-detail.no-active-connection-detected-and-this-device-wasnt-found-on-the':
      '当前未检测到活跃连接，也未在当前 Wi-Fi 发现这台设备。',
    'device-detail.no-records-yet': '暂无记录',
    'device-detail.platform': '平台',
    'device-detail.receive-and-save-the-clipboard-and-files-sent-from-this-device':
      '接收并保存这台设备发来的剪贴板和文件',
    'device-detail.receive-sync-data-from-this-device':
      '接收来自该设备的同步数据',
    'device-detail.received-clipboard': '收到剪贴板',
    'device-detail.received-files': '收到文件',
    'device-detail.receiving-data-from-this-device-is-allowed':
      '已允许接收来自这台设备的数据。',
    'device-detail.receiving-data-from-this-device-is-off':
      '已关闭接收来自这台设备的数据。',
    'device-detail.records-from-this-device': '来自这台设备的记录',
    'device-detail.remove-lan-pairing': '解除局域网配对',
    'device-detail.remove-lan-pairing-with': '解除与 {0} 的局域网配对？',
    'device-detail.remove-server-access': '移除服务器访问',
    'device-detail.remove-server-access-for': '移除 {0} 的服务器访问？',
    'device-detail.removed-server-access-for': '已移除 {0} 的服务器访问{1}',
    'device-detail.removing': '正在移除…',
    'device-detail.send-to-it': '向它发送',
    'device-detail.send-to-this-device': '发送到该设备',
    'device-detail.sending-to-this-device-is-allowed': '已允许发送到这台设备。',
    'device-detail.sending-to-this-device-is-off': '已关闭发送到这台设备。',
    'device-detail.stats-come-from-the-sync-history-currently-kept-on-this-device-a':
      '统计来自本机当前保留的同步历史，仅包含从这台设备收到的内容。',
    'device-detail.status-device-status': 'STATUS · 设备状态',
    'device-detail.sync-control-sync-controls': 'SYNC CONTROL · 同步控制',
    'device-detail.sync-sync-data': 'SYNC · 同步数据',
    'device-detail.sync-with-this-device': '与这台设备的同步',
    'device-detail.that-device-will-no-longer-be-able-to-access-this-devices-conten':
      '该设备将无法再通过服务器访问本机内容，服务器设备网络密钥会更新。同一设备的局域网配对不受影响，仍需单独解除。已经收到的内容不会被远程擦除。此操作无法撤销。',
    'device-detail.the-other-device-hasnt-allowed-receiving': '对方未允许接收',
    'device-detail.this-device-is-no-longer-in-the-device-list':
      '这台设备已经不在设备列表中。',
    'device-detail.this-device-was-found-on-the-current-wi-fi-and-can-connect-direc':
      '已在当前 Wi-Fi 发现这台设备，可通过局域网直连。',
    'device-detail.this-only-removes-the-lan-pairing-between-this-phone-and-the-dev':
      '只会解除这台手机与该设备之间的局域网配对；服务器设备网络及其他配对不受影响。已经收到的内容不会被远程擦除。此操作无法撤销。',
    'device-detail.total-file-size': '文件总大小',
    'device-detail.view-this-devices-status-info-and-sync-statistics':
      '查看这台设备的状态、信息和同步统计。',
    'index.cant-show-this-devices-qr-code-update-necto-and-try-again':
      '无法显示本机二维码，请更新 Necto 后重试。',
    'index.connected-to-server-reconnects-automatically-when-the-network-re':
      '已接入服务器，网络恢复后自动重连',
    'index.connected-via-server': '已通过服务器接入',
    'index.connecting-to-server': '正在连接服务器',
    'index.connection-source': '连接来源：{0}',
    'index.current-connection': '当前连接：{0}',
    'index.device-list': '设备列表',
    'index.devices': '{0} 台',
    'index.devices-devices': 'DEVICES · 设备',
    'index.devices_one': '{0} 台',
    'index.devices_other': '{0} 台',
    'index.each-device-row-shows-whether-it-came-from-lan-pairing-or-remote':
      '设备行显示连接来源是局域网配对还是服务器远程，以及当前实际可用的路线。',
    'index.found-now': '· 当前发现',
    'index.generate-this-devices-qr-code': '生成本机二维码',
    'index.generating-this-devices-qr-code': '正在生成本机二维码…',
    'index.hide-offline-devices': '隐藏离线设备',
    'index.history-still-available': '历史仍可查看',
    'index.if-the-other-device-also-has-necto-open-it-should-appear-here':
      '如果另一台设备也打开了 Necto，它应该会出现在这里。',
    'index.lan': '局域网',
    'index.lan-pairing': '局域网配对',
    'index.lan-pairing-started-check-the-6-digit-verification-code':
      '已通过局域网发起配对，请核对 6 位验证码。',
    'index.last-scan': '最近扫描：',
    'index.make-sure-the-other-device-has-necto-open-and-is-connected-to-th':
      '请确认另一台设备已打开 Necto，并与手机连接到同一个 Wi-Fi（路由器未开启 AP 隔离）。',
    'index.manage-this-device-lan-devices-and-server-connections':
      '管理本机、局域网设备与服务器连接。',
    'index.nearby-devices': '附近设备',
    'index.nearby-nearby-devices': 'NEARBY · 附近设备',
    'index.no-device-list-received-yet': '还没有收到设备列表。',
    'index.no-lan-devices-found': '没有发现局域网设备',
    'index.no-other-devices-are-online-right-now': '当前没有在线的其他设备。',
    'index.not-connected': '当前未连接',
    'index.not-connected-2': '未接入',
    'index.not-paired-yet': '尚未配对',
    'index.once-connected-to-a-server-devices-not-on-the-same-wi-fi-can-syn':
      '接入服务器后，不在同一 Wi-Fi 的设备也能加密同步；配对码与设备邀请都在服务器屏中管理。',
    'index.open-necto-on-another-device-tap-scan-in-the-top-right-and-scan':
      '让另一台设备打开 Necto，在右上角点击“扫码”，扫描此二维码即可与本机配对。',
    'index.pair-nearby-devices-below-or-connect-via-server-connection-other':
      '尚未配对设备，暂时不能分享文件。请从下方配对附近设备，或在“服务器连接”接入后，这里会显示其他设备及其连接方式。',
    'index.pair-with-nearby-device-over-lan': '与附近设备 {0} 进行局域网配对',
    'index.paired': '已配对',
    'index.peers-device-list': 'PEERS · 设备列表',
    'index.reading-this-devices-info': '正在读取本机信息',
    'index.regenerate-this-devices-qr-code': '重新生成本机二维码',
    'index.remote-access-is-on-you-can-manage-server-devices':
      '远程接入已开启，可管理服务器设备',
    'index.removed': '已被移除',
    'index.scanning-current-wi-fi': '正在扫描当前 Wi-Fi…',
    'index.server-access-was-removed-pair-again-to-reconnect':
      '服务器访问已被移除，可重新配对接入',
    'index.server-connection': '服务器连接',
    'index.server-connection-2': '服务器连接：{0}，{1}',
    'index.server-server-connection': 'SERVER · 服务器连接',
    'index.server-settings': '服务器设置',
    'index.show-offline-devices': '显示离线设备',
    'index.showing-devices': '显示 {0} / {1} 台',
    'index.showing-devices_one': '显示 {0} / {1} 台',
    'index.showing-devices_other': '显示 {0} / {1} 台',
    'index.starting-local-service': '正在打开本机服务',
    'index.sync-paused-reconnects-automatically-after-resuming':
      '同步已暂停，恢复后自动重连',
    'index.sync-remotely-and-invite-other-devices-after-connecting':
      '接入后可远程同步并邀请其他设备',
    'index.tap-the-button-below-to-generate-this-devices-qr-code':
      '点击下方按钮生成本机二维码。',
    'index.temporarily-offline': '暂时离线',
    'index.this-device': '本机状态：{0}，{1}',
    'index.this-device-is-ready-no-internet-needed': '本机已就绪，无需联网',
    'index.this-device-is-running': '本机运行中',
    'index.this-device-this-device': 'THIS DEVICE · 当前设备',
    'index.this-devices-pairing-qr-code': '本机配对二维码',
    'index.this-devices-qr-code': '本机二维码',
    'index.this-devices-qr-code-has-expired-generate-a-new-one':
      '本机二维码已失效。请重新生成。',
    'index.this-lists-nearby-devices-with-necto-open-on-the-same-wi-fi-tap':
      '这里列出同一 Wi-Fi 内已打开 Necto 的附近设备。点击“配对”由对方允许并核对 6 位验证码；右上角的“扫码”也可以扫描另一台设备生成的“本机二维码”。',
    'index.this-version-doesnt-support-scanning-qr-codes-update-necto':
      '当前版本不支持扫码，请更新 Necto。',
    'index.unit-devices': '台',
    'index.use-the-server-pairing-code-in-server-connection-on-this-page':
      '服务器配对码请到本页“服务器连接”中使用。',
    'index.view-device-details': '查看设备详情 {0}',
    'index.waiting-for-a-lan-scan': '等待扫描局域网。',
    'index.waiting-for-another-device-to-scan': '等待另一台设备扫码…',
  },
  'pages-history': {
    'components.content-detail.index.checksum-mismatch-reason':
      '文件完整性校验失败。',
    'components.content-detail.index.storage-full-reason':
      '接收方存储空间不足。',
    'components.content-detail.index.timeout-reason': '文件传输超时。',
    'components.content-detail.index.reason': '原因',
    'components.content-detail.index.share-file': '分享文件',
    'components.content-detail.index.sharing-file': '正在分享…',
    'components.content-detail.index.send-again': '再次发送',
    'components.content-detail.index.send-this-record-again':
      '再次发送这条记录',
    'components.content-detail.index.declining': '正在拒收…',
    'components.content-detail.index.could-not-decline-the-incoming-file':
      '无法拒收这个文件，请稍后再试。',
    'components.content-detail.index.chunks': '{0}/{1} 个分块',
    'components.content-detail.index.file-actions-note':
      '「分享文件」会打开系统分享面板；「复制路径」只会复制保存位置，不会移动或删除文件。',
    'components.content-detail.index.captured': '收录时间',
    'components.content-detail.index.cancelled': '已取消',
    'components.content-detail.index.sending': '发送中',
    'components.content-detail.index.clipboard-clipboard-details':
      'CONTENT · 内容详情',
    'components.content-detail.index.clipboard-details': '内容详情',
    'components.content-detail.index.copies-on-some-devices-have-expired':
      '部分设备副本已过期。',
    'components.content-detail.index.copy-only-writes-to-the-system-clipboard-it-does-not-paste-into':
      '「复制」只会写入系统剪贴板，不会自动粘贴到其他应用，也不会发送到其他设备。',
    'components.content-detail.index.copy-file-path-only-writes-to-the-saved-location':
      '「复制路径」只会复制文件保存位置，不会移动、重发或删除文件。',
    'components.content-detail.index.declined': '已拒绝',
    'components.content-detail.index.receiver-declined': '已拒收',
    'components.content-detail.index.delivered': '已送达',
    'components.content-detail.index.partially-delivered': '部分送达',
    'components.content-detail.index.delivery-expired': '投递已过期。',
    'components.content-detail.index.delivery-records': '传送记录',
    'components.content-detail.index.all-devices': '全部设备',
    'components.content-detail.index.expired': '已过期',
    'components.content-detail.index.format': '格式',
    'components.content-detail.index.file-path': '保存位置',
    'components.content-detail.index.image-preview': '图片预览',
    'components.content-detail.index.retry-count': '重试次数',
    'components.content-detail.index.retry-send': '重试发送',
    'components.content-detail.index.retry-count-value': '已重试 {0} 次',
    'components.content-detail.index.receive-state': '接收状态',
    'components.content-detail.index.received': '已接收',
    'components.content-detail.index.receiving': '接收中',
    'components.content-detail.index.recipient-declined-reason':
      '接收方已拒收该文件。',
    'components.content-detail.index.you-declined-reason':
      '你已拒收该文件。',
    'components.content-detail.index.recipient-cancelled-reason':
      '接收方已取消接收该文件。',
    'components.content-detail.index.sender-cancelled-reason':
      '发送方已取消发送。',
    'components.content-detail.index.retry-limit-reason':
      '已达到最大重试次数。',
    'components.content-detail.index.it-may-have-been-deleted-or-cleared-go-back-to-clipboard-history':
      '它可能已被删除或清理，请返回内容列表查看其他内容。',
    'components.content-detail.index.partially-expired': '部分过期',
    'components.content-detail.index.pending': '待发送',
    'components.content-detail.index.send-failed': '发送失败',
    'components.content-detail.index.sensitive-content-saved-in-this-devices-history-but-not-written':
      '敏感内容：已保存在本机历史中，但不会自动写入剪贴板或发送；可点「确认发送一次」，或点「复制」手动放回。',
    'components.content-detail.index.confirm-send': '确认发送一次',
    'components.content-detail.index.confirm-sending-this-sensitive-record-once':
      '确认发送这条敏感记录一次',
    'components.content-detail.index.skipped': '已跳过',
    'components.content-detail.index.source': '来源',
    'components.content-detail.index.the-receiver-has-turned-off-receiving-for-this-content-type':
      '接收方关闭了这类内容的接收。',
    'components.content-detail.index.the-receiver-has-turned-off-reconnect-catch-up':
      '接收方关闭了重连补齐。',
    'components.content-detail.index.the-recipient-was-removed-from-the-device-network':
      '收件人已移出设备网络。',
    'components.content-detail.index.you-cancelled-sending-this-file-to-this-device':
      '你取消了向这台设备发送。',
    'components.content-detail.index.this-device-has-turned-off-sending-for-this-content-type':
      '本机关闭了这类内容的发送。',
    'components.content-detail.index.this-record-is-no-longer-in-clipboard-history':
      '这条记录已经不在本机内容记录中。',
    'components.content-detail.index.view-the-full-content-and-put-it-back-on-the-system-clipboard':
      '查看完整内容，并将它放回系统剪贴板。',
    'components.content-detail.index.view-the-files-save-path-and-available-actions':
      '查看文件信息、传送进度、保存位置与可用操作。',
    'components.content-row.index.copy-path': '复制路径',
    'components.content-row.index.copy-this-files-save-path':
      '复制这个文件的保存路径',
    'components.content-row.index.delete-record': '删除记录 {0}',
    'components.content-row.index.saved-to': '已保存到',
    'components.content-row.index.sensitive': '敏感',
    'components.content-row.index.show-actions': '显示操作',
    'components.content-row.index.file-not-available-for-sharing':
      '文件已不在本机保存位置，无法分享。',
    'components.content-row.index.view-details': '查看详情',
    'components.content-row.index.view-clipboard-details': '查看剪贴板详情',
    'content-list.description':
      '发送、同步和查看本机保存的剪贴板内容与文件记录。',
    'content-list.task-manager': '任务管理',
    'content-list.task-manager-description': '进行中 {0} · 待重试 {1}',
    'content-list.task-manager-empty': '暂无进行中或待重试任务',
    'content-list.open-task-manager': '打开同步任务管理',
    'content-list.search-placeholder': '搜索内容、文件名或设备名称…',
    'content-list.search-label': '搜索内容记录',
    'content-list.clear-search': '清除搜索',
    'content-list.reset-filters': '清除搜索与筛选',
    'content-list.no-content-yet': '还没有内容记录。',
    'content-list.no-content-yet-description':
      '发送文字或同步剪贴板；发送或收到的图片、文件等内容会出现在这里。',
    'content-list.no-content-matches': '当前条件下没有内容。',
    'content-list.no-content-matches-description':
      '换一个内容类别或搜索关键词试试。',
    'content-list.footnote':
      '剪贴板内容会自动同步；文件通过系统分享菜单发送。收到的文件保存在本机，清理记录不会删除已保存的文件。',
    'history-list.all': '全部',
    'history-list.pinned-only': '仅看置顶',
    'history-list.clear': '清空',
    'history-list.clear-all': '确认清空',
    'history-list.clear-content-history': '清空内容记录',
    'history-list.clear-content-history-2': '清空内容记录？',
    'history-list.clearing': '正在清空…',
    'history-list.clipboard-content-syncs-automatically-just-confirm-the-prompt-wh':
      '剪贴板内容会自动同步；回到 Necto 时按提示确认即可。',
    'history-list.clipboard-content-syncs-automatically-text-images-and-rich-text':
      '剪贴板内容会自动同步；发送或收到的文字、图片和富文本会出现在这里。',
    'history-list.entries': '{0}，{1} 条',
    'history-list.entries_one': '{0}，{1} 条',
    'history-list.entries_other': '{0}，{1} 条',
    'history-list.file-history': '文件记录',
    'history-list.files-are-sent-through-the-system-share-menu-received-and-sent-f':
      '文件通过系统分享菜单发送；收到与发出的文件记录在这里。',
    'history-list.filtered-to-items': '筛选出 {0} 条',
    'history-list.filtered-to-items_one': '筛选出 {0} 条',
    'history-list.filtered-to-items_other': '筛选出 {0} 条',
    'history-list.no-clipboard-content-matches-the-current-filters':
      '当前条件下没有剪贴板内容。',
    'history-list.no-clipboard-history-yet': '还没有剪贴板记录。',
    'history-list.no-file-history-yet': '还没有文件记录。',
    'history-list.no-files-match-the-current-filters': '当前条件下没有文件。',
    'history-list.received-files-are-saved-on-this-device-clearing-records-wont-de':
      '收到的文件会保存在本机；清理记录不会删除已保存的文件。',
    'history-list.search-clipboard-content-or-device-names':
      '搜索剪贴板内容或设备名称…',
    'history-list.search-clipboard-history': '搜索剪贴板记录',
    'history-list.search-file-history': '搜索文件记录',
    'history-list.search-file-names-or-device-names': '搜索文件名或设备名称…',
    'history-list.send-text-or-sync-the-current-clipboard-clipboard-history-suppor':
      '发送文字或同步当前剪贴板；剪贴板记录支持搜索、筛选与置顶。',
    'history-list.sync-clipboard': '发送当前剪贴板',
    'history-list.sync-current-clipboard': '发送当前剪贴板',
    'history-list.syncing': '同步中…',
    'history-list.tap-share-in-other-apps-and-choose-necto-to-send-files-sent-and':
      '在其他应用里点「分享」，选择 Necto 即可发送文件；收到与发出的文件会出现在这里。',
    'history-list.this-device-stores-entries': '本机保存 {0} 条',
    'history-list.this-device-stores-entries_one': '本机保存 {0} 条',
    'history-list.this-device-stores-entries_other': '本机保存 {0} 条',
    'history-list.this-device-stores-file-records': '本机保存 {0} 个文件记录',
    'history-list.this-device-stores-file-records_one':
      '本机保存 {0} 个文件记录',
    'history-list.this-device-stores-file-records_other':
      '本机保存 {0} 个文件记录',
    'history-list.this-will-clear-unpinned-content-history-saved-on-this-phone-inc':
      '将清空这台手机保存的未置顶内容记录，包括文字、图片和文件记录；置顶条目和本机已保存的文件不受影响。此操作无法撤销。',
    'history-list.this-will-remove-this-file-record-files-already-saved-on-this-de':
      '将移除这条文件记录；本机已保存的文件不会被删除，且记录无法恢复。',
    'history-list.try-a-different-content-type-or-search-term':
      '换一个内容类别或搜索关键词试试。',
    'history-list.try-a-different-search-term': '换一个搜索关键词试试。',
  },
  'pages-onboarding': {
    'index.clipboard-file-and-notification-sync': '剪贴板、文件与通知同步',
    'index.devices-found': '发现 {0} 台设备',
    'index.devices-found_one': '发现 {0} 台设备',
    'index.devices-found_other': '发现 {0} 台设备',
    'index.initialization-failed': '初始化失败',
    'index.joining-a-server-device-network-requires-a-pairing-code-generate':
      '加入服务器设备网络只能使用已连接该服务器的设备生成的配对码。让对方在“设备 → 服务器连接”生成配对码， 扫描屏幕二维码或粘贴到下方；配对时需要核对 6 位验证码。',
    'index.knot': '· 结绳',
    'index.lan-lan-pairing': 'LAN · 局域网配对',
    'index.lan-pairing-is-only-established-by-scanning-here-devices-with-ne':
      '局域网配对只通过这里扫描建立：同一 Wi-Fi 内已打开 Necto 的设备会列在这里。 点击配对并核对 6 位验证码后，即可建立局域网连接，不需要配对码。',
    'index.loading-local-data': '正在加载本机数据…',
    'index.looking-for-lan-devices': '正在查找局域网设备…',
    'index.looking-for-necto-devices-on-your-lan':
      '正在查找局域网内的 Necto 设备…',
    'index.necto-mobile-local-first-end-to-end-encrypted':
      'Necto 手机版 · 本地优先，端到端加密',
    'index.no-lan-devices-found-make-sure-necto-is-open-on-the-other-device':
      '没有发现局域网设备。请确认另一台设备已打开 Necto，并与手机连接同一个 Wi-Fi。',
    'index.pair-with-lan-device': '与局域网设备 {0} 配对',
    'index.pairing-cancelled-this-pairing-code-is-no-longer-valid-generate':
      '已取消配对。这个配对码已经失效，请在发码设备上重新生成后再试。',
    'index.pairing-code': '配对码',
    'index.pairing-failed-check-the-pairing-code-and-network-then-try-again':
      '配对失败，请检查配对码和网络后重试。',
    'index.pairing-was-declined-generate-a-new-pairing-code-on-the-device-s':
      '配对被拒绝，请在发码设备上重新生成配对码后再试。',
    'index.paste-from-clipboard': '从剪贴板粘贴',
    'index.paste-pairing-code': '粘贴配对码',
    'index.scan-for-lan-devices-again': '重新扫描局域网设备',
    'index.scan-for-nearby-devices-to-pair-over-lan':
      '扫描附近设备，进行局域网配对',
    'index.scanning-code': '正在扫码…',
    'index.server-server': 'SERVER · 服务器',
    'index.shared-text-images-or-files-are-added-to-the-send-queue-necto-se':
      '分享文件前需要先配对设备；配对完成后，可通过系统分享菜单发送文件。',
    'index.the-device-showing-the-pairing-code-isnt-responding-make-sure-it':
      '发码设备没有响应。请确认它在线，并重新生成配对码后再试。',
    'index.theres-no-text-in-the-clipboard-copy-the-pairing-code-generated':
      '剪贴板中没有文本。请先复制桌面端生成的配对码。',
    'index.this-device-has-been-removed': '这台设备已被移除',
    'index.this-pairing-code-has-already-been-used-or-cancelled-generate-a':
      '这个配对码已被使用或已取消，请重新生成一个。每个配对码只能给一台新设备使用。',
    'index.this-pairing-code-has-expired-generate-a-new-one-on-the-device-t':
      '这个配对码已过期，请在发码设备上重新生成后再试。每个配对码只能给一台新设备使用。',
    'index.this-version-doesnt-support-lan-device-discovery-so-lan-pairing':
      '当前版本暂不支持局域网设备发现，无法进行局域网配对；可使用下方配对码连接服务器。',
    'index.unknown-error': '未知错误',
    'index.waiting-for-a-lan-device-scan': '等待扫描局域网设备。',
  },
  'pages-overview': {
    'index.background-keep-alive': '后台保活',
    'index.captured-today': '今日收录',
    'index.checked-when-you-return-to-the-app-you-can-also-send-from-the-sh':
      '回到 App 时检查，也可从分享菜单发送',
    'index.clipboard-reading': '剪贴板读取',
    'index.content-is-saved-on-this-device-first-connection-status-is-on-th':
      '内容会先保存在本机；连接状态可在“设备”页查看。',
    'index.entries-captured-in-the-last-7-days': '近 7 天共收录 {0} 条',
    'index.entries-captured-in-the-last-7-days_one': '近 7 天共收录 {0} 条',
    'index.entries-captured-in-the-last-7-days_other': '近 7 天共收录 {0} 条',
    'index.excluded-from-cleanup': '不参与清理',
    'index.files': '· 文件',
    'index.fri': '五',
    'index.items-last-7-days': '条 · 近 7 天',
    'index.last-7-days': '近 7 天',
    'index.last-captured': '上次收录',
    'index.local-runtime-local-runtime': 'LOCAL RUNTIME · 本机运行',
    'index.local-runtime-status-capture-cadence-and-recent-records':
      '本机运行状态、收录节奏与最近记录。',
    'index.manually-triggered': '手动触发',
    'index.mon': '一',
    'index.no-records-yet': '还没有记录。',
    'index.not-checked': '待检测',
    'index.on-this-device': '本机运行',
    'index.once-you-receive-or-send-content-daily-capture-counts-will-appea':
      '收到或发送内容后，这里会出现每天的收录量。',
    'index.once-you-receive-or-send-content-recent-records-will-appear-here':
      '收到或发送内容后，这里会显示最近记录。',
    'index.overview-overview': 'OVERVIEW · 运行总览',
    'index.recent-recent': 'RECENT · 最近',
    'index.recent-records': '最近记录',
    'index.recording': '正在记录',
    'index.records-on-this-device': '本机记录',
    'index.rhythm-capture-rhythm': 'RHYTHM · 收录节奏',
    'index.runtime-runtime-info': 'RUNTIME · 运行信息',
    'index.sat': '六',
    'index.saved-history-wont-be-affected-you-can-resume-here-when-needed':
      '已保存的历史不受影响。需要时可在此恢复。',
    'index.sync-resumes-automatically-at': '将在 {0} 自动恢复同步。',
    'index.saved-on-this-device': '已保存在本机',
    'index.sensitive-flag': '敏感标记',
    'index.sun': '日',
    'index.sync-is-on-for-this-device': '本机同步已开启',
    'index.sync-is-paused-on-this-device': '本机同步已暂停',
    'index.text-files': '文字与文件',
    'index.this-device-only-by-default': '默认仅本机',
    'index.thu': '四',
    'index.today': '今天',
    'index.try-copying-some-text': '复制一段文字试试',
    'index.tue': '二',
    'index.unit-entries': '条',
    'index.waiting-for-the-first-capture': '等待首次收录',
    'index.wed': '三',
  },
  'pages-send': {
    'index.current-clipboard-content-filled-in-you-can-keep-editing':
      '已填入当前剪贴板内容，可以继续编辑。',
    'index.enter-text-to-send': '输入要发送的文字…',
    'index.files-are-sent-over-the-encrypted-file-channel-and-added-to-file':
      '文件会通过加密文件通道发送，并写入文件记录。',
    'index.fill-with-clipboard-text': '填入剪贴板文本',
    'index.lan-sending': '局域网发送',
    'index.no-devices-can-receive-content-yet-connect-one-from-the-devices':
      '还没有可接收内容的设备，请先到“设备”页接入',
    'index.saved-to-this-devices-history-and-queued-to-send':
      '已保存到本机历史并加入发送队列。',
    'index.send-files-from-the-share-menu': '从分享菜单发送文件',
    'index.send-send-content': 'SEND · 发送内容',
    'index.send-text': '发送文字',
    'index.sending': '发送中…',
    'index.sent-as-soon-as-you-type-it-sent-items-will-appear-in-clipboard':
      '输入后直接发送；发送记录会出现在剪贴板记录中。',
    'index.sent-over-lan': '已通过局域网发送。',
    'index.sent-over-the-fallback-route': '已通过备用线路发送。',
    'index.sent-to-other-devices': '已发送给其他设备。',
    'index.sent-via-direct-connection': '已通过直连发送。',
    'index.sync-paused-resume-to-send': '同步已暂停，恢复后可发送',
    'index.tap-share-in-photos-files-or-another-app-and-choose-necto-to-sen':
      '在相册、文件管理或其他应用里点“分享”，选择 Necto，即可加密发送文档、图片、压缩包等任意格式的文件。服务器离线时也会尝试发送给同一局域网内的已配对设备；收到的文件会出现在“文件”页中。',
    'index.text-send-text': 'TEXT · 发送文字',
    'index.text-to-send': '要发送的文字',
    'index.the-device-is-temporarily-offline-your-content-is-saved-and-will':
      '设备暂时离线，内容已保存；它上线后会自动发送。',
    'index.theres-no-text-in-the-clipboard': '剪贴板中没有文本。',
    'index.type-text-or-share-files-from-the-share-menu-clipboard-content-s':
      '输入文字或从分享菜单分享文件。剪贴板内容会自动同步，需要时回到 Necto 确认即可。',
    'index.will-try-sending-over-lan': '将尝试通过局域网发送…',
  },
  'pages-settings': {
    'sync-settings.device-list-devices': '设备列表',
    'sync-settings.device-list-display': '设备列表显示',
    'sync-settings.device-list-display-description': '开启后设备页只列出当前在线的设备；离线设备的记录与内容仍保留在本机。',
    'about-settings.about-about': 'ABOUT · 关于',
    'about-settings.is-encrypted-in-transit-only-between-this-device-and-paired-devi':
      '上的数据只在本机与已配对设备之间加密传输。',
    'about-settings.local-first-end-to-end-encrypted-sync-your-clipboard-files-and-n':
      '本地优先，端到端加密。同步剪贴板、文件和通知。',
    'about-settings.necto-mobile': 'Necto 手机版',
    'about-settings.settings-about': 'SETTINGS · 关于',
    'about-settings.tie-your-devices-into-a-knot': '把设备系成一个结。',
    'about-settings.tie-your-devices-into-a-knot-data-on':
      '把设备系成一个结。设备',
    'appearance-settings.after-switching-interface-text-prompts-and-time-format-all-chang':
      '切换后界面文字、提示与时间格式会一起变化。',
    'appearance-settings.choose-a-color-scheme-buttons-cards-status-colors-and-charts-swi':
      '选择一套配色；按钮、卡片、状态与图表会一起切换，保持界面一致。',
    'appearance-settings.current-appearance-current-language-these-preferences-arent-sync':
      '当前外观：{theme} · 当前语言：{locale}。这些偏好不会同步到其他设备。',
    'appearance-settings.display-language': '显示语言',
    'appearance-settings.settings-appearance-language': 'SETTINGS · 外观与语言',
    'appearance-settings.theme': '主题',
    'appearance-settings.theme-and-language-are-saved-only-on-this-device-and-take-effect':
      '主题与语言只保存在这台设备，点选后立即生效。',
    'battery-settings.battery-optimization': '电池优化',
    'battery-settings.battery-optimization-disabled': '已忽略电池优化',
    'battery-settings.battery-optimization-not-disabled-may-be-suspended-by-the-system':
      '未忽略电池优化（可能被系统休眠）',
    'battery-settings.checking': '正在检查…',
    'battery-settings.even-if-the-system-suspends-it-the-server-keeps-text-and-files-s':
      '即使被系统休眠，服务器也会保留发来的文本与文件；下次连上时会补收。通知栏会显示同步状态。',
    'battery-settings.ignoring-battery-optimization-reduces-the-chance-of-being-suspen':
      '忽略电池优化可以减少锁屏后被系统休眠的概率。部分厂商系统还需要在系统设置里允许 Necto 自启动。',
    'battery-settings.manage': '管理',
    'battery-settings.open-settings': '去设置',
    'battery-settings.settings-background-activity': 'SETTINGS · 后台运行',
    'components.editable-setting-row.tap-to-edit': '点击修改。',
    'components.settings-section-shell.index.back-to-settings': '返回设置',
    'device-settings.device-model': '设备型号',
    'device-settings.device-name': '设备名称',
    'device-settings.device-name-saved-but-the-other-device-may-need-a-refresh':
      '已保存设备名称。其他设备可能稍后才会刷新显示。',
    'device-settings.rename-this-device-or-view-its-model-and-device-id':
      '修改本机在其他设备中的显示名称，或查看型号与设备 ID。',
    'device-settings.save-device-name': '保存设备名称',
    'device-settings.save-name': '保存名称',
    'device-settings.saving': '保存中…',
    'device-settings.settings-this-device': 'SETTINGS · 本机',
    'device-settings.the-device-key-does-not-change-and-the-existing-pairing-keeps-working':
      '设备密钥不会改变，已有配对无需重新建立。',
    'device-settings.the-device-name-appears-in-other-devices-lists-the-device-key-is':
      '设备名称会显示在其他设备的列表中。设备密钥由系统安全存储加密，只保存在这台手机上。',
    'device-settings.the-name-is-shown-to-paired-devices-and-does-not-change-this-devic':
      '名称只作为已配对设备中的显示名，不参与身份或安全判定。最多 120 个字符。',
    'device-settings.view-device-name-model-and-device-id':
      '查看设备名称、型号和设备 ID。',
    'index.back-to-devices': '返回设备',
    'limit-settings.auto-apply-window-for-reconnect-catch-up-minutes':
      '补同步自动应用最近分钟数',
    'limit-settings.clipboard-retention': '剪贴板保留策略',
    'limit-settings.clipboard-retention-policy-saved': '已保存剪贴板保留策略。',
    'limit-settings.keep-days': '最多保留天数',
    'limit-settings.keep-items': '未置顶条目上限',
    'limit-settings.pinned-entries-and-file-records-are-not-governed-by-this-limit-set-0':
      '置顶条目和文件记录不受此策略限制；任一维度填 0 表示不限制。',
    'limit-settings.retention-days-must-be-between-0-and-3650-0-means-unlimited':
      '保留天数需要在 0 到 3650 之间（0 表示不限制）。',
    'limit-settings.retention-items-must-be-between-0-and-50000-0-means-unlimited':
      '条目上限需要在 0 到 50000 之间（0 表示不限制）。',
    'limit-settings.save-clipboard-retention-policy': '保存剪贴板保留策略',
    'limit-settings.unpinned-clipboard-entries-older-than-the-day-limit-or-beyond-the-item-li':
      '超出天数或条目上限的未置顶剪贴板记录会在新增内容时自动清理。',
    'limit-settings.clipboard-auto-apply-duration-saved':
      '已保存剪贴板自动应用时长。',
    'limit-settings.clipboard-auto-apply-time-must-be-between-0-and-10080-minutes-0':
      '剪贴板自动应用时长需要在 0 到 10080 分钟之间（0 表示不限制）。',
    'limit-settings.control-how-many-files-can-be-received-at-once-and-the-time-rang':
      '控制剪贴板保留策略、同一时间接收的文件数量、文件发送失败后的重试次数，以及重连补同步时自动应用剪贴板的时间范围。',
    'limit-settings.during-reconnect-catch-up-remote-clipboard-content-older-than-th':
      '重连补同步时，超过下面分钟数的远端剪贴板只写入历史，不自动覆盖当前剪贴板。0 表示不限制。',
    'limit-settings.outgoing-file-retry-count': '文件发送重试次数',
    'limit-settings.after-a-file-share-fails-it-retries-automatically-with-growing-intervals':
      '文件发送失败后会自动重试；每次重试的等待时间逐次增加。默认 5 次。',
    'limit-settings.file-retry-count-must-be-between-0-and-20':
      '重试次数需要在 0 到 20 之间。',
    'limit-settings.file-retry-count-saved': '已保存文件发送重试次数。',
    'limit-settings.spool-storage': '本地文件暂存',
    'limit-settings.spool-storage-description': '本机用于断点续传的临时加密块；仍有活动传输引用时不会清理。',
    'limit-settings.storage-management': '存储管理',
    'limit-settings.storage-management-description': '本机临时加密块 spool，只保存在此设备，不跨设备同步；清理不会影响已接收或已发送的文件。',
    'limit-settings.spool-usage': '已用 / 上限',
    'limit-settings.spool-reclaimable': '可回收空间',
    'limit-settings.spool-last-cleanup': '最近一次清理',
    'limit-settings.never-cleaned': '从未清理',
    'limit-settings.spool-over-limit': '已超出上限：空间回收前将拒绝新的接收文件。',
    'limit-settings.clean-spool-now': '立即清理',
    'limit-settings.spool-cleaned': '已完成清理。',
    'limit-settings.spool-max-mib': '暂存上限（MiB）',
    'limit-settings.spool-max-error': '暂存上限必须在 64 到 8192 MiB 之间。',
    'limit-settings.spool-ttl-hours': '暂存保留时间（小时）',
    'limit-settings.spool-ttl-error': '暂存保留时间必须在 1 到 720 小时之间。',
    'limit-settings.spool-policy-saved': '已保存本地文件暂存策略。',
    'limit-settings.save-spool-policy': '保存本地文件暂存策略',
    'limit-settings.save-outgoing-file-retry-count':
      '保存文件发送重试次数',
    'limit-settings.save': '保存',
    'limit-settings.save-max-concurrent-incoming-files':
      '保存同时接收的文件数量',
    'limit-settings.save-reconnect-catch-up-auto-apply-minutes':
      '保存补同步自动应用分钟数',
    'limit-settings.saving': '保存中…',
    'limit-settings.settings-files-clipboard': 'SETTINGS · 文件与剪贴板',
    'limit-settings.simultaneous-file-limit': '同时接收的文件数量',
    'limit-settings.simultaneous-file-limit-must-be-between-0-and-32-0-means-no-limi':
      '同时接收的文件数量需要在 0 到 32 之间（0 表示不限制）。',
    'limit-settings.simultaneous-file-limit-saved':
      '已保存同时接收的文件数量。',
    'limit-settings.simultaneous-outgoing-file-limit': '同时发送的文件数量',
    'limit-settings.simultaneous-outgoing-file-limit-description': '同一时间最多发送多少份文件副本；超过数量的任务会等待并发槽位释放。0 表示不限制。',
    'limit-settings.simultaneous-outgoing-file-limit-error': '同时发送的文件数量需要在 0 到 32 之间。',
    'limit-settings.simultaneous-outgoing-file-limit-saved': '已保存同时发送的文件数量。',
    'limit-settings.save-outgoing-file-limit': '保存同时发送的文件数量',
    'limit-settings.max-file-size-mib': '接收文件大小上限（MiB）',
    'limit-settings.max-file-size-description': '单个文件超过此大小时会拒绝接收。0 表示不限制。',
    'limit-settings.max-file-size-error': '接收文件大小上限不能为负数。',
    'limit-settings.max-file-size-saved': '已保存接收文件大小上限。',
    'limit-settings.save-max-file-size': '保存接收文件大小上限',
    'limit-settings.upload-policy': '上传策略',
    'limit-settings.upload-policy-description': 'eager 在发送 Offer 前上传，lazy 在对方接受后上传。',
    'limit-settings.upload-policy-eager': 'eager',
    'limit-settings.upload-policy-lazy': 'lazy',
    'limit-settings.upload-policy-saved': '已切换上传策略。',
    'limit-settings.auto-accept-files': '自动接收文件',
    'limit-settings.auto-accept-files-description': '关闭后收到文件会直接以“已关闭自动接收”拒绝。',
    'limit-settings.auto-accept-files-saved': '已保存自动接收文件设置。',
    'limit-settings.the-maximum-number-of-files-received-at-once-extra-files-wait-in':
      '同一时间最多接收多少个文件；超过数量的文件会排队，等前面的文件完成后再依次接收。0 表示不限制。',
    'limit-settings.unit-days': '天',
    'limit-settings.unit-days_one': '天',
    'limit-settings.unit-days_other': '天',
    'limit-settings.unit-files': '个',
    'limit-settings.unit-files_one': '个',
    'limit-settings.unit-files_other': '个',
    'limit-settings.unit-items': '条',
    'limit-settings.unit-items_one': '条',
    'limit-settings.unit-items_other': '条',
    'limit-settings.unit-minutes': '分钟',
    'limit-settings.unit-minutes_one': '分钟',
    'limit-settings.unit-minutes_other': '分钟',
    'limit-settings.unit-retries': '次',
    'limit-settings.unit-retries_one': '次',
    'limit-settings.unit-retries_other': '次',
    'limit-settings.unit-hours': '小时',
    'limit-settings.unit-hours_one': '小时',
    'limit-settings.unit-hours_other': '小时',
    'notification-settings.checking-notification-access': '正在检查通知使用权',
    'notification-settings.enable-notification-access': '开启通知使用权',
    'notification-settings.manage-notification-access': '管理通知使用权',
    'notification-settings.notification-content-is-never-written-to-server-logs-the-system':
      '通知正文不会写入服务器日志。通知使用权由系统管理，可以随时在这里打开系统设置修改。',
    'notification-settings.notification-sync-is-off': '通知同步未开启',
    'notification-settings.notification-sync-is-on': '通知同步已开启',
    'notification-settings.notify-notification-sync': 'NOTIFY · 通知同步',
    'notification-settings.settings-notification-sync': 'SETTINGS · 通知同步',
    'notification-settings.when-enabled-notifications-received-on-the-phone-are-encrypted-a':
      '开启后，手机收到的通知会加密同步到其他已配对设备；支持直接回复的通知可在桌面回复。',
    'permission-settings.allow-receiving': '允许接收{0}',
    'permission-settings.allow-sending': '允许发送{0}',
    'permission-settings.allowed': '已允许',
    'permission-settings.off': '已关闭',
    'permission-settings.receive': '接收',
    'permission-settings.sending-requires-this-device-to-allow-sending-and-the-other-devi':
      '发送需要本机允许发送，且对方允许接收；接收只由本机开关决定。更改会立即保存，并在服务器或局域网连接可用时同步给对方。',
    'permission-settings.settings-sync-permissions': 'SETTINGS · 同步权限',
    'permission-settings.text': '{0}{1}：{2}。',
    'permission-settings.these-are-global-settings-applied-to-all-paired-devices-on-this':
      '这些是本机对所有已配对设备生效的全局默认。可按内容类别选择是否允许发送、接收；单台设备在“设备详情 → 内容权限”中的单独设置优先于这里的默认。',
    'server-settings.after-a-disconnection-auto-reconnect-intervals-increase-graduall':
      '断线后的自动重连间隔会逐步增加，最长 5 分钟。服务器长期不可用时可以暂停自动重连；同一局域网内的已配对设备仍可直连同步。',
    'server-settings.after-leaving-this-device-will-stop-syncing-with-the-current-ser':
      '退出后本机不再同步当前服务器设备网络，已收到的历史仍保留在本机；局域网直连不受影响。之后可以加入另一个服务器设备网络。',
    'server-settings.auto-reconnect-pause-duration': '暂停自动重连时长',
    'server-settings.auto-reconnect-paused': '已暂停自动重连',
    'server-settings.auto-reconnect-paused-for': '已暂停自动重连 {0}。',
    'server-settings.auto-reconnect-resumed': '已恢复自动重连。',
    'server-settings.close-pairing-code': '关闭配对码',
    'server-settings.connect-to-the-server-to-generate-a-server-invite-local-use-is-u':
      '需要连接服务器才能生成服务器邀请。本机使用不受影响。',
    'server-settings.copied': '已复制',
    'server-settings.copy-pairing-code': '复制配对码',
    'server-settings.generate-pairing-code': '生成配对码',
    'server-settings.hours': '{0} 小时',
    'server-settings.hours_one': '{0} 小时',
    'server-settings.hours_other': '{0} 小时',
    'server-settings.lan-direct-connections-are-unaffected':
      '，局域网直连不受影响。',
    'server-settings.leave': '退出',
    'server-settings.leave-server-device-network': '退出服务器设备网络',
    'server-settings.leave-server-device-network-2': '退出服务器设备网络？',
    'server-settings.left-the-server-device-network-lan-direct-connections-are-unaffe':
      '已退出服务器设备网络。局域网直连不受影响。',
    'server-settings.manage-member-invitations-for-the-current-server-here-on-the-new':
      '这里管理与当前服务器的成员邀请：新设备打开“设备 → 服务器连接”，用扫码或粘贴配对码加入当前服务器，再核对 6 位验证码。要与附近设备直接同步，请使用“局域网配对”。',
    'server-settings.manage-server-remote-access-device-invitations-auto-reconnect-an':
      '管理服务器远程接入、设备邀请、自动重连和退出。',
    'server-settings.minutes': '{0} 分钟',
    'server-settings.minutes_one': '{0} 分钟',
    'server-settings.minutes_other': '{0} 分钟',
    'server-settings.n-1-hour': '1 小时',
    'server-settings.n-15-minutes': '15 分钟',
    'server-settings.n-24-hours': '24 小时',
    'server-settings.n-30-minutes': '30 分钟',
    'server-settings.n-4-hours': '4 小时',
    'server-settings.n-5-minutes': '5 分钟',
    'server-settings.offline-reconnect': '离线重连',
    'server-settings.once-connected-to-a-server-you-can-generate-device-invitations-m':
      '接入服务器后，可以在这里生成设备邀请、管理自动重连和退出服务器设备网络。',
    'server-settings.pairing-qr-code': '配对二维码',
    'server-settings.pause-auto-reconnect': '暂停自动重连',
    'server-settings.reconnect-auto-reconnect': 'RECONNECT · 自动重连',
    'server-settings.reconnect-now': '立即重连',
    'server-settings.regenerate-pairing-code': '重新生成配对码',
    'server-settings.resume-auto-reconnect': '恢复自动重连',
    'server-settings.server-device-management': '服务器设备管理',
    'server-settings.server-remote-server-access': 'SERVER · 服务器远程接入',
    'server-settings.server-server-device-management':
      'SERVER · 服务器设备管理',
    'server-settings.settings-server': 'SETTINGS · 服务器',
    'server-settings.sync-is-paused-resume-sync-in-overview-first':
      '同步已暂停。请先到“总览”恢复同步。',
    'server-settings.sync-is-paused-resume-sync-in-overview-first-2':
      '同步已暂停。请先在“总览”恢复同步。',
    'server-settings.the-pairing-code-has-expired-tap-generate-new-pairing-code':
      '配对码已失效。请点“重新生成配对码”。',
    'server-settings.the-pairing-code-is-kept-on-this-device-for-5-minutes-only-and-c':
      '配对码只在本机保留 5 分钟、只能使用一次，每台新设备都需要单独生成一个配对码。配对成功后，新设备会出现在已接入设备列表里，服务器恢复后会自动登记。',
    'server-settings.to': '至',
    'server-settings.waiting-for-a-new-device-to-connect-with-a-pairing-code':
      '等待新设备使用配对码连接…',
    'settings-menu.checking': '检查中',
    'settings-menu.content-permissions': '内容与权限',
    'settings-menu.global-sending-types': '全局 · 发送 {0}/{1} 类',
    'settings-menu.manage-this-device-sync-content-permissions-and-runtime-preferen':
      '管理本机、同步、内容权限与运行偏好。',
    'settings-menu.necto-mobile-tying-your-devices-together':
      'Necto 手机版 · 把设备系成一个结。',
    'settings-menu.other': '其他',
    'settings-menu.reading': '读取中',
    'settings-menu.receive-files-at-once-auto-apply-for-min':
      '同时接收 {0} 个文件 · 自动应用 {1} 分钟',
    'settings-menu.receiving-types': '· 接收 {0}/{1} 类',
    'settings-menu.settings-settings': 'SETTINGS · 设置',
    'settings-menu.sync-toggle-lan-direct-connection-and-reconnect-catch-up':
      '同步开关、局域网直连与重连补齐',
    'settings-menu.syncing': '同步中',
    'settings-menu.tap-a-category-to-view-or-change-settings-saved-changes-apply-im':
      '点按分类查看或修改设置；更改保存后会立即同步到本机。',
    'settings-menu.theme-language': '主题：{0} · 语言：{1}',
    'settings-menu.this-device-connections': '本机与连接',
    'sync-settings.active-now': ' · 当前活动',
    'sync-settings.actual-listening-port-udp': '实际监听端口：UDP {0}。',
    'sync-settings.after-reconnecting-missed-content-will-be-caught-up':
      '重连后会补齐错过的内容。',
    'sync-settings.after-reconnecting-queued-items-from-offline-periods-will-be-dec':
      '重连后将拒绝离线积压，发送端会显示已拒绝。',
    'sync-settings.allow-lan-direct-connection-on-network':
      '在网络 {0} 上允许局域网直连',
    'sync-settings.allowed-networks': '允许使用的网络',
    'sync-settings.applying': '正在应用…',
    'sync-settings.catch-up-on-missed-content': '补齐错过的内容',
    'sync-settings.catch-up-reconnect-catch-up': 'CATCH-UP · 重连补齐',
    'sync-settings.disable-catch-up': '关闭补齐',
    'sync-settings.enable-catch-up': '开启补齐',
    'sync-settings.lan-direct-connection-is-off-server-connections-are-unaffected':
      '局域网直连已关闭，服务器连接不受影响。',
    'sync-settings.lan-direct-connection-is-on': '局域网直连已开启。',
    'sync-settings.lan-lan-direct': 'LAN · 局域网直连',
    'sync-settings.lan-mode': '局域网模式',
    'sync-settings.manage-sync-switches-lan-direct-connections-and-reconnect-catch':
      '管理同步开关、局域网直连与重连补齐。服务器接入、设备邀请和自动重连在“服务器”中。',
    'sync-settings.no-address-yet': '尚无地址',
    'sync-settings.no-network-is-available-or-this-version-cant-read-the-network-li':
      '当前没有可用网络，或此版本不支持读取网络列表。',
    'sync-settings.not-listening-on-a-lan-port-right-now':
      '当前未监听局域网端口。',
    'sync-settings.pause-duration': '暂停时长',
    'sync-settings.pause-for-1-hour': '1 小时',
    'sync-settings.pause-for-15-minutes': '15 分钟',
    'sync-settings.pause-for-24-hours': '24 小时',
    'sync-settings.pause-for-30-minutes': '30 分钟',
    'sync-settings.pause-for-4-hours': '4 小时',
    'sync-settings.pause-for-5-minutes': '5 分钟',
    'sync-settings.pause-until-manually-resumed': '直到手动恢复',
    'sync-settings.sync-resumes-automatically-at': '将在 {0} 自动恢复同步。',
    'sync-settings.saving': '正在保存…',
    'sync-settings.settings-sync-lan': 'SETTINGS · 同步与局域网',
    'sync-settings.sync-is-paused-saved-history-remains-on-this-phone':
      '同步已暂停。已保存的历史仍在手机里。',
    'sync-settings.sync-resumed': '同步已恢复。',
    'sync-settings.sync-switch': '同步开关',
    'sync-settings.sync-this-device-sync': 'SYNC · 本机同步',
    'sync-settings.the-checked-list-and-port-are-live-values-your-selections-are-ke':
      '勾选列表与端口为实时值；网络暂不可用时保留选择。',
    'sync-settings.turn-off-lan': '关闭局域网',
    'sync-settings.turn-on-lan': '开启局域网',
    'sync-settings.waiting-for-this-network': '等待该网络',
    'sync-settings.when-enabled-lan-connections-and-pairing-are-used-only-on-the-ne':
      '开启后只在你勾选的网络中使用局域网连接和配对；关闭后服务器路径仍然可用。Android 同一时间通常只有一个活动网络，系统只允许当前活动网络监听。',
    'sync-settings.when-enabled-reconnecting-to-the-server-or-lan-devices-receives':
      '开启后，重新连接服务器或局域网设备时会接收离线期间产生的剪贴板内容和文件。关闭后，这些积压会在下载正文前被拒绝，发送端会同步显示「已拒绝」。',
    'sync-settings.while-paused-no-new-content-is-sent-or-received-existing-history':
      '暂停后不会再收发新内容；手机里已有的历史不会受影响。恢复后会继续补齐离线期间的内容。',
  },
  services: {
    'runtime.auto-reconnect-pause-duration-must-be-between-1-minute-and-7-day':
      '暂停自动重连时长必须在 1 分钟到 7 天之间。',
    'runtime.auto-reconnect-paused-lan-direct-connections-are-still-available':
      '已暂停自动重连，局域网直连仍可使用。',
    'runtime.cannot-remove-this-device': '不能移除本机设备',
    'runtime.cant-connect-to-the-server-right-now-make-sure-the-server-is-on':
      '暂时无法连接服务器。请确认服务器已开机并正在运行 Necto 服务。Necto 会自动重试。',
    'runtime.cant-reach-the-server-check-the-server-address-and-your-network':
      '无法访问服务器。请检查服务器地址和当前网络连接。Necto 会自动重试。',
    'runtime.cant-reply-to-this-notification-the-original-notification-is-gon':
      '无法回复此通知：原通知已消失，或不支持直接回复。',
    'runtime.clipboard-content-is-empty': '剪贴板内容为空。',
    'runtime.clipboard-is-empty': '剪贴板为空。',
    'runtime.no-paired-device-can-receive-this-content-right-now':
      '当前没有可接收这条内容的已配对设备。',
    'runtime.only-a-local-clipboard-record-can-be-confirmed-sent':
      '只能确认发送本机剪贴板历史中的记录。',
    'runtime.only-a-record-created-on-this-device-can-be-confirmed-sent':
      '只能确认发送本机创建的记录。',
    'runtime.this-clipboard-record-cant-be-resent':
      '这条记录无法重新发送。',
    'runtime.this-clipboard-record-has-no-inline-content-to-send':
      '这条记录没有可发送的内联内容。',
    'runtime.this-clipboard-record-is-too-large-to-confirm-send-directly':
      '这条记录超过 256 KiB，无法直接确认发送。',
    'runtime.connect-to-the-server-to-leave-the-server-device-network-check-y':
      '需要连接服务器才能退出服务器设备网络，请检查连接后重试。',
    'runtime.connect-to-the-server-to-remove-server-access-check-your-connect':
      '需要连接服务器才能移除服务器访问，请检查连接后重试。',
    'runtime.connecting': '正在连接…',
    'runtime.pause-duration-must-be-between-1-minute-and-7-days':
      '暂停时长必须在 1 分钟到 7 天之间。',
    'runtime.retention-days-must-be-between-0-and-3650':
      '保留天数需要在 0 到 3650 之间（0 表示不限制）。',
    'runtime.retention-items-must-be-between-0-and-50000':
      '条目上限需要在 0 到 50000 之间（0 表示不限制）。',
    'runtime.the-device-name-cant-be-empty': '设备名称不能为空。',
    'runtime.the-device-name-cant-contain-control-characters':
      '设备名称不能包含控制字符。',
    'runtime.the-device-name-cant-exceed-120-characters':
      '设备名称不能超过 120 个字符。',
    'runtime.could-not-accept-a-local-direct-connection-check-your-network-an':
      '本地直连接入失败，请检查网络后重试。',
    'runtime.couldnt-generate-the-native-share-file-descriptor':
      '无法生成原生分享文件描述。',
    'runtime.couldnt-read-native-share-chunks': '无法读取原生分享分块。',
    'runtime.couldnt-read-the-shared-file-completely-please-share-it-again':
      '无法读取完整的分享文件，请重新分享。',
    'runtime.couldnt-send-the-notification-reply-please-try-again-later':
      '无法发送通知回复，请稍后重试。',
    'runtime.couldnt-set-up-lan-pairing-make-sure-this-device-has-finished-in':
      '无法建立局域网配对，请确认本机已完成初始化。',
    'runtime.couldnt-verify-the-servers-identity-make-sure-youre-connecting-t':
      '无法验证服务器身份。请确认连接的是已配对的服务器。',
    'runtime.couldnt-write-to-clipboard': '写入剪贴板失败。',
    'runtime.couldnt-write-to-the-system-clipboard-please-try-again-later':
      '写入系统剪贴板失败，请稍后重试。',
    'runtime.deleted-on-this-device-but-other-devices-couldnt-be-notified':
      '已在本机删除，但未能通知其他设备。',
    'runtime.device-information-hasnt-finished-syncing-please-try-again-later':
      '设备信息尚未同步完成，请稍后重试。',
    'runtime.file-item-has-mismatched-content-id':
      '文件 item 的 content_id 不一致。',
    'runtime.invalid-device-id': '无效的设备 ID',
    'runtime.invalid-server-address-format': '服务器地址格式不正确',
    'runtime.lan-pairing-supports-at-most-two-devices':
      '局域网配对最多只能有两台设备',
    'runtime.local-direct-connection-error-try-again-later':
      '本地直连出错，请稍后重试。',
    'runtime.local-direct-listener-failed-check-your-network-and-try-again':
      '本地直连监听失败，请检查网络后重试。',
    'runtime.local-direct-session-failed-try-again-later':
      '本地直连会话失败，请稍后重试。',
    'runtime.local-network-discovery-failed-check-your-wi-fi-and-try-again':
      '本地网络发现失败，请检查 Wi-Fi 后重试。',
    'runtime.necto-phone': 'Necto 手机',
    'runtime.no-devices-allow-receiving-files-allow-files-in-sync-permissions':
      '没有设备允许接收文件。请在同步权限中允许文件。',
    'runtime.no-paired-device-allows-both-sending-and-receiving-this-content-type':
      '没有已配对设备同时允许发送和接收{0}。请检查“设置 → 同步权限”及各设备的“内容权限”。',
    'runtime.no-paired-device-allows-receiving-this-content-type':
      '没有已配对设备允许接收{0}。请在对方设备的“内容权限”中开启“接收{0}”。',
    'runtime.this-device-has-not-allowed-sending-this-content-type':
      '本机没有允许向已配对设备发送{0}。请在“设置 → 同步权限”或对应设备的“内容权限”中开启“发送{0}”。',
    'runtime.no-local-direct-connection-address-is-configured-for-the-server':
      '未配置服务器的本地直连地址。',
    'runtime.no-usable-device-network-key-on-this-device-yet':
      '本机还没有可用的设备网络密钥。',
    'runtime.not-connected-to-a-server-and-no-paired-lan-devices-were-found':
      '未连接到服务器，也没有找到已配对的局域网设备',
    'runtime.not-connected-to-the-server-and-no-paired-lan-devices-were-found':
      '未连接到服务器，也没有找到已配对的局域网设备。请确认对方已配对并打开 Necto，并与手机连接同一个 Wi-Fi；可在“设备”页扫描局域网设备。',
    'runtime.not-paired': '未配对',
    'runtime.notification-sync-failed-please-try-again-later':
      '通知同步失败，请稍后重试。',
    'runtime.offline': '已离线',
    'runtime.pair-first': '请先完成配对。',
    'runtime.pair-first-or-wait-for-necto-to-finish-initializing':
      '请先完成配对，或等待 Necto 完成初始化。',
    'runtime.pair-first-then-generate-a-pairing-code':
      '请先完成配对，再生成配对码。',
    'runtime.pair-first-then-invite-a-new-device':
      '请先完成配对，再邀请新设备。',
    'runtime.pair-first-then-pause-auto-reconnect':
      '请先完成配对，再暂停自动重连。',
    'runtime.paired-starting-sync': '配对成功。正在开始同步。',
    'runtime.paired-the-lan-device-network-is-ready':
      '配对成功。局域网设备网络已就绪。',
    'runtime.pin-saved-on-this-device-but-it-couldnt-be-synced-to-other-devic':
      '置顶已保存在本机，但未能同步到其他设备。',
    'runtime.server-connection-lost-necto-will-retry-automatically-saved-hist':
      '服务器连接中断，Necto 会自动重试。已保存的历史仍在本机。',
    'runtime.share-cancelled': '已取消分享。',
    'runtime.file-sent-to-device': '已发送给 {0}。',
    'runtime.file-send-cancelled-for-device': '已取消向 {0} 的发送。',
    'runtime.the-recipient-declined-the-file-from-device':
      '对方已拒收该文件。',
    'runtime.the-recipient-declined-the-file': '接收方已拒收该文件。',
    'runtime.the-recipient-cancelled-the-file': '接收方已取消该文件传输。',
    'runtime.file-declined': '已拒收该文件。',
    'runtime.the-sender-cancelled-the-file': '发送方已取消发送。',
    'runtime.file-share-retry-limit-reached':
      '已达到最大重试次数（{0} 次），文件发送失败。',
    'runtime.share-send-failed-try-again-later': '分享发送失败，请稍后重试。',
    'runtime.some-devices-are-temporarily-unreachable-the-file-is-kept-the-re':
      '部分设备暂时不可达，文件已保留；稍后会自动重试其余设备。',
    'runtime.some-devices-are-unreachable-for-now-the-file-is-kept-the-remain':
      '部分设备暂不可达，文件已保留；稍后会自动重试其余设备。',
    'runtime.some-devices-havent-received-the-file-copies-yet-try-again-later':
      '部分设备的文件副本暂未送达，稍后重试。',
    'runtime.sync-is-paused-resume-sync-before-generating-a-pairing-code':
      '同步已暂停，请恢复后再生成配对码。',
    'runtime.sync-is-paused-resume-sync-before-inviting-a-new-device':
      '同步已暂停，请恢复后再邀请新设备。',
    'runtime.sync-is-paused-resume-sync-before-pairing':
      '同步已暂停，请恢复后再配对。',
    'runtime.sync-is-paused-resume-sync-before-sending':
      '同步已暂停，请恢复后再发送。',
    'runtime.tap-scan-in-the-top-right-corner-or-tap-a-nearby-device-to-start':
      '请在右上角点击“扫码”，或点击附近设备发起局域网配对。',
    'runtime.text-exceeds-256-kib-and-can-only-be-sent-as-a-file-but-no-sendi':
      '文本超过 256 KiB，只能作为文件发送，但当前没有可用的发送通道。',
    'runtime.that-device-cant-receive-files-extra-long-text-can-only-be-sent':
      '该设备不允许接收文件；超长文本只能作为文件发送。',
    'runtime.that-device-cant-receive-this-content-type-or-sending-is-turned':
      '该设备不允许接收这类内容，或本机已在“同步权限”中关闭发送。',
    'runtime.that-device-is-not-in-the-current-device-network':
      '该设备不在当前设备网络中。',
    'runtime.that-device-is-not-in-the-server-device-network':
      '该设备不在服务器设备网络中。',
    'runtime.that-device-isnt-connected-over-lan': '该设备不在局域网直连中。',
    'runtime.the-device-was-not-found-on-the-local-network':
      '本地网络中没有找到该设备。',
    'runtime.the-new-device-declined-to-join-this-pairing-code-is-no-longer-v':
      '新设备拒绝加入，这个配对码已失效。请重新生成配对码。',
    'runtime.the-new-device-joined-and-is-now-paired-you-can-send-it-clipboar':
      '新设备已加入并完成配对，现在可以给它发送剪贴板和文件。',
    'runtime.the-other-device-declined-the-pairing-request':
      '对方拒绝了配对请求。',
    'runtime.the-other-device-didnt-confirm-the-pairing-request-try-again-lat':
      '对方没有确认配对请求，请稍后重试。',
    'runtime.the-other-device-has-already-joined-the-device-network-no-need-t':
      '对方已经加入设备网络，无需重复邀请。',
    'runtime.the-other-device-has-already-joined-the-device-network-no-need-t-2':
      '对方已经加入设备网络，无需重新配对。',
    'runtime.the-other-device-has-removed-lan-pairing-with-this-device':
      '对方已解除与本机的局域网配对。',
    'runtime.the-pairing-code-returned-by-the-other-device-is-invalid':
      '对方返回的配对码无效。',
    'runtime.the-server-address-must-use-http-s-or-ws-s':
      '服务器地址应使用 http(s) 或 ws(s)',
    'runtime.the-file-is-too-large-for-the-receiving-device':
      '文件太大，接收设备无法保存。',
    'runtime.the-receiving-device-cant-receive-files':
      '接收设备不支持接收文件。',
    'runtime.the-receiving-device-didnt-accept-the-file':
      '接收设备没有接收这个文件。请检查对方的内容权限或文件大小限制。',
    'runtime.the-receiving-device-doesnt-support-this-file':
      '接收设备不支持这种文件。',
    'runtime.the-server-is-offline-and-shared-content-cant-be-sent-over-lan-r':
      '服务器离线，且暂时无法通过局域网发送分享内容。请确认服务器在线，或其他已配对的 Necto 设备已打开并与手机连接到同一个 Wi-Fi。',
    'runtime.the-shared-files-content-has-changed-share-it-again':
      '分享的文件内容已变化，请重新分享。',
    'runtime.theres-no-content-in-the-clipboard-to-send':
      '剪贴板中没有可发送的内容。',
    'runtime.theres-no-text-to-copy': '没有可复制的文本。',
    'runtime.this-device-doesnt-support-lan-pairing':
      '当前设备不支持局域网配对。',
    'runtime.this-device-doesnt-support-this-connection-method-update-necto':
      '当前设备不支持此连接方式，请更新 Necto。',
    'runtime.this-device-has-already-joined-a-server-device-network-leave-the':
      '这台设备已加入服务器设备网络；请先退出当前服务器设备网络，再加入其他设备网络。',
    'runtime.this-device-hasnt-finished-initializing-please-try-again-later':
      '设备尚未完成初始化，请稍后重试。',
    'runtime.this-lan-pairing-already-has-two-devices-scan-a-different-lan-de':
      '这个局域网配对已经有两台设备，请扫描另一台局域网设备。',
    'runtime.this-version-doesnt-support-formatted-clipboard-content-update-n':
      '当前版本不支持带格式的剪贴板内容，请更新 Necto。',
    'runtime.this-version-doesnt-support-native-share-encoding-update-necto':
      '当前版本不支持原生分享编码，请更新 Necto。',
    'runtime.this-version-doesnt-support-showing-qr-codes-update-necto':
      '当前版本不支持显示二维码，请更新 Necto。',
    'runtime.timed-out-connecting-to-the-other-device-make-sure-necto-is-open':
      '连接对方设备超时。请确认对方已打开 Necto，并与本机在同一个局域网。',
    'runtime.timed-out-connecting-to-the-server-make-sure-the-server-is-runni':
      '连接服务器超时。请确认服务器是否正常运行，并检查当前网络。Necto 会自动重试。',
    'runtime.timed-out-waiting-for-the-other-device-to-confirm-the-pairing-re':
      '等待对方确认配对请求超时。',
    'runtime.unknown-content-type': '未知的内容类别',
    'runtime.unpinning-was-saved-on-this-device-but-couldnt-be-synced-to-othe':
      '取消置顶已保存在本机，但未能同步到其他设备。',
    'runtime.view-file-records-on-the-file-history-page':
      '文件记录请在文件历史页查看。',
    'runtime.youre-not-connected-to-a-server-connect-first-to-generate-an-inv':
      '当前未连接服务器，连接后才能生成邀请配对码。',
    'runtime.youre-not-connected-to-a-server-to-pair-with-a-nearby-device-sca':
      '当前未连接服务器。要与附近设备配对，请扫描附近设备，或生成本机二维码让其他设备扫码。',
    'runtime.youre-not-in-a-server-device-network-right-now':
      '当前不在服务器设备网络中。',
  },
  'pages-tasks': {
    'index.eyebrow': 'TASKS · 任务管理',
    'index.title': '任务管理',
    'index.description': '查看正在同步、等待重试以及已结束的同步任务。',
    'index.status-filter': '状态筛选',
    'index.filter-active': '进行中',
    'index.filter-retrying': '待重试',
    'index.filter-completed': '已完成',
    'index.filter-failed': '未送达',
    'index.filter-cancelled': '已取消',
    'index.visible-summary': '显示 {0} / {1} 个任务',
    'index.no-tasks': '当前筛选下没有同步任务。',
    'index.no-tasks-description': '选择其他状态，或返回内容查看记录。',
    'index.retry-count': '已重试 {0}/{1} 次',
    'index.all-devices': '全部设备',
    'index.to-target': '发送给 {0}',
    'index.last-sent': '上次发送 {0}',
    'index.next-send': '下次发送 {0}',
    'index.task-progress': '已传输 {0} / {1}',
    'index.receiving': '接收中',
  },
  utils: {
    'device-names.from': '来自 {0}',
    'device-names.from-this-device-to-other-devices': '本机发送给其他设备',
    'device-names.other-devices': '其他设备',
    'device-names.plain-text': '纯文本',
    'device-names.this-devices-clipboard': '本机剪贴板',
    'device-names.unknown-device': '未知设备',
    'device-names.unnamed-device': '未命名设备',
    'format.browser': '浏览器',
    'format.lan-connection': '局域网接入',
    'format.server-access-removed': '服务器接入已移除',
    'format.starting': '启动中',
    'format.text': '{0} 月 {1} 日 {2}',
    'format.this-device-only': '仅本机',
    'format.today': '今天 {0}',
  },
};
