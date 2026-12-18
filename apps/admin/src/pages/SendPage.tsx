import { Icon } from "../components/Icon";
import { PageHeader, PanelHeading, StatusBadge } from "../components/Ui";
import { buttonPrimary, eyebrowLight, panel } from "../components/uiStyles";
import { cn } from "../lib/cn";

export function SendPage() {
  return (
    <>
      <PageHeader
        eyebrow="SEND · 发送"
        title={<>发送之前，<em>先成为成员。</em></>}
        description="管理员账号只解锁只读面板。浏览器只有经过 SAS 配对成为 Web 成员，才能用 knot_key 加密并签名内容。"
        actions={<StatusBadge tone="warning">未解锁 · 待接入</StatusBadge>}
      />

      <section
        className="relative mb-5 flex flex-col items-start gap-3 overflow-hidden rounded-[21px] bg-linear-to-br from-pine-900 via-[#1b4236] to-[#173a30] px-6 py-6 text-paper shadow-[0_18px_42px_rgb(13_32_26/0.15)] min-[761px]:flex-row min-[761px]:items-center min-[761px]:gap-[26px] min-[761px]:px-8 min-[761px]:py-[29px]"
        aria-labelledby="send-boundary-title"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 -top-24 size-72 rounded-full bg-vermilion/20 blur-3xl"
        />
        <div className="relative grid size-[75px] flex-none place-items-center min-[761px]:size-[118px]" aria-hidden="true">
          <span className="absolute h-11 w-[72px] rotate-[32deg] rounded-[50%] border border-paper/25 min-[761px]:h-16 min-[761px]:w-[100px]" />
          <span className="absolute h-11 w-[72px] -rotate-[32deg] rounded-[50%] border border-vermilion/55 min-[761px]:h-16 min-[761px]:w-[100px]" />
          <span className="relative z-10 inline-grid size-[46px] place-items-center rounded-[15px] border border-paper/15 bg-pine-950/70 text-[#edb28d] shadow-lg shadow-black/20 min-[761px]:size-[60px] min-[761px]:rounded-[18px]">
            <Icon name="lock" size={32} />
          </span>
        </div>
        <div className="relative z-10 flex-1">
          <p className={cn(eyebrowLight, "mb-1 text-[8px]")}>MEMBER-GATED CHANNEL</p>
          <h2
            id="send-boundary-title"
            className="font-display text-[22px] font-semibold tracking-[-0.025em] min-[761px]:text-[27px]"
          >
            登录凭据不能代替成员密钥。
          </h2>
          <p className="mt-2 max-w-[820px] text-xs leading-[1.8] text-paper/65 [&_code]:mx-0.5 [&_code]:rounded [&_code]:bg-paper/10 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[#f2c59c]">
            Bearer token 只证明你是管理台的操作员，不在 knot 成员表里，也不能构造合法的
            <code>ClipPut</code> 或 <code>FileOffer</code>。发送通道会验证成员身份与当前 epoch 的密钥，
            所以这个版本没有提供“仅凭登录直接发送”的绕过接口。
          </p>
        </div>
      </section>

      <div className="mb-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(300px,0.85fr)]">
        <section className={panel} aria-labelledby="send-composer-title">
          <PanelHeading
            title="发送剪贴板"
            description="解锁后：输入文本，经 necto/1 加密并投递到选定设备。"
            action={
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.04em] whitespace-nowrap text-muted">
                <Icon name="lock" size={14} /> 已禁用
              </span>
            }
          />
          <div className="rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-[17px]" aria-disabled="true">
            <label htmlFor="send-preview" className="mb-2 block text-[11px] font-semibold text-muted">
              文本内容
            </label>
            <textarea
              id="send-preview"
              className="block w-full resize-y rounded-[10px] border border-line bg-[#fffdf8]/75 p-[13px] text-[13px] leading-[1.7] text-ink opacity-70 placeholder:text-faint disabled:opacity-70"
              disabled
              rows={7}
              placeholder="解锁成 Web 成员后，在这里输入要同步到设备的文字…"
            />
            <div className="mt-[13px] flex flex-col items-start gap-3 text-[11px] text-muted min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between">
              <span>收件人：全部设备</span>
              <button type="button" className={cn(buttonPrimary, "min-w-[152px]")} disabled>
                解锁后发送 <Icon name="send" size={17} />
              </button>
            </div>
          </div>
          <p className="mt-4 flex items-start gap-[7px] text-[11px] leading-[1.6] text-muted">
            <Icon name="shield" size={15} className="mt-0.5 shrink-0" />
            这里不会把输入发给服务器保存；发送路径需要浏览器侧签名与加密。
          </p>
        </section>

        <aside className={panel} aria-labelledby="readiness-title">
          <PanelHeading title="发送能力清单" description="两把钥匙，缺一不可。" />
          <ol className="m-0 flex list-none flex-col gap-0 p-0">
            <li className="flex items-start gap-2.5 border-b border-line py-[15px]">
              <span className="inline-grid size-7 flex-none place-items-center rounded-[9px] border border-transparent bg-moss-soft text-[#376149]">
                <Icon name="check" size={16} />
              </span>
              <div className="flex-1">
                <strong className="block text-xs font-semibold">管理员登录</strong>
                <p className="my-2 text-[11px] leading-[1.65] text-muted">Bearer 会话，只读管理 API。</p>
                <StatusBadge tone="success">已实现</StatusBadge>
              </div>
            </li>
            <li className="flex items-start gap-2.5 border-b border-line py-[15px]">
              <span className="inline-grid size-7 flex-none place-items-center rounded-[9px] border border-line bg-paper text-muted">
                <Icon name="lock" size={15} />
              </span>
              <div className="flex-1">
                <strong className="block text-xs font-semibold">浏览器成员解锁</strong>
                <p className="my-2 text-[11px] leading-[1.65] text-muted">
                  SAS 配对、X25519 KeyGrant、浏览器身份密钥与 KeyGrant 持久化。
                </p>
                <StatusBadge tone="warning">待接入</StatusBadge>
              </div>
            </li>
            <li className="flex items-start gap-2.5 py-[15px]">
              <span className="inline-grid size-7 flex-none place-items-center rounded-[9px] border border-line bg-paper text-muted">
                <Icon name="send" size={15} />
              </span>
              <div className="flex-1">
                <strong className="block text-xs font-semibold">加密发送通道</strong>
                <p className="my-2 text-[11px] leading-[1.65] text-muted">
                  core-ts 经 /ws/v1 完成握手、ClipPut 与文件上传。
                </p>
                <StatusBadge tone="warning">待接入</StatusBadge>
              </div>
            </li>
          </ol>
        </aside>
      </div>

      <section className={cn(panel, "mb-2")} aria-labelledby="plan-title">
        <PanelHeading
          title="完整的解锁路径"
          description="这是已经写进协议文档的边界；当前版本只完成了第一层。"
        />
        <div className="grid grid-cols-1 gap-[18px] sm:grid-cols-2 xl:grid-cols-4 xl:gap-5">
          <div className="border-t border-line pt-[13px]">
            <span className="font-mono text-[10px] tracking-[0.08em] text-vermilion">01</span>
            <h3 className="mt-[7px] font-display text-lg font-semibold tracking-[-0.02em]">可信设备发起 SAS</h3>
            <p className="mt-1.5 text-[11px] leading-[1.75] text-muted">
              在已加入 knot 的设备上运行{" "}
              <code className="rounded bg-paper px-1 py-0.5 text-ink-soft">necto pair --sas</code>
              ，得到 6 位一次性码。
            </p>
          </div>
          <div className="border-t border-line pt-[13px]">
            <span className="font-mono text-[10px] tracking-[0.08em] text-vermilion">02</span>
            <h3 className="mt-[7px] font-display text-lg font-semibold tracking-[-0.02em]">浏览器生成身份</h3>
            <p className="mt-1.5 text-[11px] leading-[1.75] text-muted">
              浏览器在本地生成 Ed25519 与 X25519 密钥，私钥只留在 IndexedDB。
            </p>
          </div>
          <div className="border-t border-line pt-[13px]">
            <span className="font-mono text-[10px] tracking-[0.08em] text-vermilion">03</span>
            <h3 className="mt-[7px] font-display text-lg font-semibold tracking-[-0.02em]">接收封装的 knot_key</h3>
            <p className="mt-1.5 text-[11px] leading-[1.75] text-muted">
              可信设备把当前 epoch 的密钥封装进 KeyGrant；明文密钥只进入页面内存。
            </p>
          </div>
          <div className="border-t border-line pt-[13px]">
            <span className="font-mono text-[10px] tracking-[0.08em] text-vermilion">04</span>
            <h3 className="mt-[7px] font-display text-lg font-semibold tracking-[-0.02em]">用标准消息发送</h3>
            <p className="mt-1.5 text-[11px] leading-[1.75] text-muted">
              浏览器生成规范 Envelope 与签名，经 WSS 交给 NAS 排队；设备无需区分来源。
            </p>
          </div>
        </div>
        <p className="mt-[22px] border-t border-line pt-4 text-[11px] leading-[1.75] text-muted">
          发送页面目前只展示边界和锁定状态，不提供可绕过的表单或 API。等设备端配对与 core-ts
          发送实现接入后，这个页面会切换为可用的文本输入与文件拖放。
        </p>
      </section>
    </>
  );
}
