import { useEffect, useState, type FormEvent } from "react";
import type { LoginResponse } from "@necto/web-shared";
import { ApiError, login } from "../lib/api";
import { cn } from "../lib/cn";
import { Brand } from "../components/Brand";
import { Icon, type IconName } from "../components/Icon";
import {
  buttonPrimary,
  buttonWide,
  eyebrow,
  eyebrowLight,
  fieldLabel,
  inputBase,
  inputShell,
} from "../components/uiStyles";
import { APP_VERSION } from "../lib/version";

interface LoginPageProps {
  onAuthenticated: (result: LoginResponse) => void;
  notice?: string;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "用户名或密码不正确。";
    if (error.status === 429) return "尝试次数过多，请稍后再试。";
    if (error.code === "network_error") return "无法连接到 NAS，请检查服务或网络。";
  }
  return "登录失败，请稍后再试。";
}

const features: { icon: IconName; title: string; detail: string }[] = [
  { icon: "shield", title: "端到端加密", detail: "中继只看得到密文信封" },
  { icon: "queue", title: "离线也送达", detail: "持久队列等设备重新上线" },
  { icon: "server", title: "自己掌握节点", detail: "一处部署，设备随时回来" },
];

export function LoginPage({ onAuthenticated, notice }: LoginPageProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retryUntil, setRetryUntil] = useState(0);
  const [clock, setClock] = useState(() => Date.now());

  const retrySeconds = Math.max(0, Math.ceil((retryUntil - clock) / 1000));

  useEffect(() => {
    if (retryUntil <= Date.now()) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [retryUntil]);

  useEffect(() => {
    if (retryUntil > 0 && retrySeconds === 0) {
      setRetryUntil(0);
      setError("");
    }
  }, [retrySeconds, retryUntil]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || retrySeconds > 0) return;
    if (!username.trim() || !password) {
      setError("请输入用户名和密码。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await login(username.trim(), password);
      setPassword("");
      onAuthenticated(result);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 429) {
        const waitMs = caught.retryAfterMs ?? 30_000;
        setRetryUntil(Date.now() + waitMs);
        setClock(Date.now());
      }
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-paper min-[981px]:grid min-[981px]:grid-cols-[minmax(460px,1.06fr)_minmax(460px,0.94fr)]">
      <section
        className="relative flex min-h-screen flex-col overflow-hidden bg-linear-to-br from-[#173e33] via-pine-900 to-pine-950 px-[clamp(32px,5vw,72px)] pb-8 pt-[42px] text-paper max-[980px]:min-h-0 max-[980px]:px-[30px] max-[980px]:pb-9 max-[980px]:pt-7 max-[560px]:px-[22px] max-[560px]:pb-7 max-[560px]:pt-6"
        aria-labelledby="login-story-title"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgb(244_240_231/0.14)_0.8px,transparent_0.8px)] [background-size:22px_22px] [mask-image:linear-gradient(to_bottom,black,transparent_72%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 top-[8%] size-80 rounded-full bg-vermilion/15 blur-3xl"
        />

        <div className="relative z-10 flex items-center justify-between">
          <Brand inverted size={44} />
          <span className="rounded-full border border-paper/20 px-2.5 py-1 font-mono text-[10px] tracking-[0.14em] text-paper/65">
            NAS / 结绳
          </span>
        </div>

        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <svg
            className="absolute right-[-20%] top-[24%] h-auto w-[min(900px,100%)] opacity-[.86] max-[980px]:right-[-25%] max-[980px]:top-[-20%] max-[980px]:w-[680px]"
            viewBox="0 0 640 640"
            preserveAspectRatio="xMidYMid slice"
          >
            <defs>
              <linearGradient id="threadA" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#f4f0e7" stopOpacity=".52" />
                <stop offset="1" stopColor="#f4f0e7" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="threadB" x1="1" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#d65a3a" stopOpacity=".8" />
                <stop offset=".7" stopColor="#d65a3a" stopOpacity="0" />
              </linearGradient>
            </defs>
            <g fill="none" stroke="url(#threadA)" strokeWidth="1.2">
              <path d="M-90 400C130 40 392 40 690 320" />
              <path d="M-150 470C160 180 470 180 760 400" />
              <path d="M60 720C170 420 400 270 640 250" />
            </g>
            <g fill="none" stroke="url(#threadB)" strokeWidth="1.4">
              <path d="M-80 250C150 520 430 570 720 290" />
              <path d="M-120 190C210 420 480 500 710 180" />
            </g>
            <g fill="none" stroke="#f4f0e7" strokeOpacity=".22" strokeWidth="1">
              <circle cx="566" cy="160" r="5" />
              <circle cx="608" cy="340" r="3" />
              <circle cx="446" cy="92" r="3" />
              <circle cx="90" cy="120" r="4" />
            </g>
          </svg>
          <div className="absolute right-[13%] top-[12%] size-[260px] rounded-full border border-paper/10 shadow-[0_0_0_42px_rgb(244_240_231/0.025),0_0_0_94px_rgb(244_240_231/0.02)]" />
          <div className="absolute -right-[140px] bottom-[7%] size-[380px] rounded-full border border-vermilion/20 shadow-[0_0_0_48px_rgb(214_90_58/0.04)]" />
          <div className="absolute right-[10%] top-[28%] size-[250px] -rotate-[13deg] opacity-95 max-[980px]:hidden">
            <span className="absolute left-2 top-[30px] size-[214px] rotate-[35deg] rounded-[50%] border border-paper/25" />
            <span className="absolute left-[27px] top-16 size-[214px] -rotate-[34deg] rounded-[50%] border border-vermilion/55" />
            <i className="absolute left-[110px] top-[114px] size-[18px] rounded-full border-4 border-pine-900 bg-vermilion shadow-[0_0_0_7px_rgb(214_90_58/0.16),0_0_36px_rgb(214_90_58/0.45)]" />
          </div>
        </div>

        <div className="relative z-10 mt-auto max-w-[620px] pt-[clamp(130px,22vh,240px)] max-[980px]:mt-0 max-[980px]:pt-20 max-[560px]:pt-[62px]">
          <p className={eyebrowLight}>TIE YOUR DEVICES INTO ONE KNOT</p>
          <h1
            id="login-story-title"
            className="max-w-[12em] font-display text-[clamp(38px,4.2vw,66px)] font-semibold leading-[1.12] tracking-[-0.045em] max-[980px]:text-[clamp(34px,7vw,52px)] max-[560px]:text-[37px]"
          >
            把设备系成一个结，
            <em className="block not-italic text-[#e98962]">从这里开始。</em>
          </h1>
          <p className="mt-[22px] max-w-[440px] text-[15px] leading-[1.9] text-paper/65 max-[560px]:text-[13px]">
            你的剪贴板与文件，只在你信任的设备之间流动。NAS 常驻在线，替离线的人守住队列。
          </p>
        </div>

        <ul
          className="relative z-10 mt-[38px] grid list-none grid-cols-3 gap-[18px] border-t border-paper/10 p-0 pt-6 max-[1180px]:grid-cols-1 max-[1180px]:gap-2.5 max-[980px]:hidden"
          aria-label="产品特性"
        >
          {features.map((feature) => (
            <li key={feature.title} className="flex items-start gap-2.5">
              <span className="inline-grid size-[35px] flex-none place-items-center rounded-[10px] border border-paper/15 bg-paper/5 text-[#e5b28f]">
                <Icon name={feature.icon} size={19} />
              </span>
              <span className="flex flex-col gap-0.5">
                <strong className="text-xs font-semibold">{feature.title}</strong>
                <small className="text-[10px] leading-[1.5] text-paper/45 max-[1180px]:hidden">
                  {feature.detail}
                </small>
              </span>
            </li>
          ))}
        </ul>

        <p className="relative z-10 mt-7 font-mono text-[9px] tracking-[0.18em] text-paper/30 max-[980px]:mt-[26px]">
          NECTO / SELF-HOSTED INFORMATION BUS
        </p>
      </section>

      <section
        className="relative grid min-h-screen place-items-center overflow-hidden bg-paper px-[clamp(24px,4vw,64px)] py-[46px] max-[980px]:min-h-0 max-[980px]:px-[22px] max-[980px]:py-9 max-[560px]:px-3.5 max-[560px]:py-6"
        aria-label="管理员登录"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-52 -right-48 size-[460px] rounded-full border border-line shadow-[0_0_0_50px_rgb(219_213_200/0.22),0_0_0_100px_rgb(219_213_200/0.13)] max-[980px]:hidden"
        />
        <div className="relative z-10 w-full max-w-[456px]">
          <div className="rounded-[26px] border border-line/85 bg-paper-raised/90 p-10 shadow-float backdrop-blur-xl max-[560px]:rounded-[21px] max-[560px]:px-[22px] max-[560px]:py-7">
            <p className={eyebrow}>ADMIN CONSOLE</p>
            <h2 className="font-display text-[36px] font-semibold leading-[1.16] tracking-[-0.035em] text-ink max-[560px]:text-[31px]">
              登录管理台
            </h2>
            <p className="mt-2.5 text-[13px] leading-[1.75] text-muted">
              使用在 NAS 本机创建的账号登录，查看队列、设备与审计记录。
            </p>

            {notice && (
              <div
                className="mt-5 flex items-start gap-2.5 rounded-[10px] border border-[#e4d7b7] bg-[#f8f0dd] px-3 py-2.5 text-xs text-[#6c572b]"
                role="status"
              >
                <Icon name="clock" size={17} className="mt-px shrink-0" />
                <span>{notice}</span>
              </div>
            )}

            <form className="mt-7 flex flex-col gap-[17px]" onSubmit={handleSubmit} noValidate>
              <label className="flex flex-col gap-[7px]">
                <span className={fieldLabel}>用户名</span>
                <span className={inputShell}>
                  <input
                    className={cn(inputBase, "disabled:opacity-65")}
                    name="username"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="例如 admin"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    disabled={busy}
                    autoFocus
                    required
                  />
                </span>
              </label>
              <label className="flex flex-col gap-[7px]">
                <span className={fieldLabel}>密码</span>
                <span className={inputShell}>
                  <input
                    className={cn(inputBase, "disabled:opacity-65")}
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    placeholder="输入管理员密码"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={busy}
                    required
                  />
                </span>
              </label>

              <div className="min-h-0" role="alert" aria-live="assertive">
                {error && (
                  <span className="flex items-center gap-[7px] rounded-[10px] border border-[#ecc9c2] bg-danger-soft px-3 py-2.5 text-xs leading-[1.5] text-danger">
                    <Icon name="alert" size={17} className="shrink-0" />
                    {retrySeconds > 0 ? `${error}（${retrySeconds} 秒）` : error}
                  </span>
                )}
              </div>

              <button
                className={cn(buttonPrimary, buttonWide)}
                type="submit"
                disabled={busy || retrySeconds > 0}
              >
                {busy ? (
                  <>
                    <Icon name="spinner" size={18} className="animate-spin" /> 正在验证…
                  </>
                ) : retrySeconds > 0 ? (
                  `请在 ${retrySeconds} 秒后重试`
                ) : (
                  <>
                    进入管理台 <Icon name="arrowRight" size={18} />
                  </>
                )}
              </button>
            </form>

            <div className="mt-[26px] flex items-start gap-3 border-t border-line pt-[22px]">
              <span className="inline-grid size-9 flex-none place-items-center rounded-[11px] bg-pine-100 text-pine-700">
                <Icon name="shield" size={20} />
              </span>
              <p className="text-[11px] leading-[1.7] text-muted">
                <strong className="mb-0.5 block text-xs font-semibold text-ink-soft">
                  登录只解锁只读面板。
                </strong>
                查看记忆与发送内容是两把不同的钥匙；发送还需要把此浏览器配对为 Web 成员。
              </p>
            </div>

            <p className="mt-[17px] text-[11px] leading-[1.7] text-muted">
              还没有账号？在 NAS 终端运行
              <code className="ml-1 inline-block whitespace-nowrap rounded-[5px] border border-line bg-paper px-[7px] py-0.5 text-ink-soft">
                necto admin add &lt;username&gt;
              </code>
            </p>
          </div>
          <p className="mt-[23px] text-center font-mono text-[9px] uppercase tracking-[0.13em] text-faint">
            Necto {APP_VERSION} · NAS admin
          </p>
        </div>
      </section>
    </main>
  );
}
