// Global desktop components — shared across all pages. Page-local components
// live in `pages/<page>/components/` (mirrors the mobile app convention).
export { Logo } from "@/components/logo";
export { Button, type ButtonProps } from "@/components/button";
export { buttonClassName } from "@/components/button/styles";
export type { ButtonSize, ButtonVariant, ButtonStyleOptions } from "@/components/button/styles";
export { Checkbox, type CheckboxProps } from "@/components/checkbox";
export { EllipsisText } from "@/components/ellipsis-text";
export { CommandPalette, type PaletteCommand } from "@/components/command-palette";
export { ConfirmModal } from "@/components/confirm-modal";
export { DirectionTag, type ContentDirection } from "@/components/direction-tag";
export { Icon, type IconName } from "@/components/icon";
export { Input, type InputProps, type InputSize, type InputStatus } from "@/components/input";
export { JoinSasModal } from "@/pages/devices/components/join-sas-modal";
export { AlertModal } from "@/components/alert-modal";
export { Modal } from "@/components/modal";
export { Notification } from "@/components/notification";
export { InputNumber } from "@/components/input-number";
export { PageHeader } from "@/components/page-header";
export { Select, type SelectOption } from "@/components/select";
export { Sidebar } from "@/components/sidebar";
export { Switch } from "@/components/switch";
export { Message, type MessageState } from "@/components/message";
export { Tooltip } from "@/components/tooltip";
export { AppHeader } from "@/components/app-header";
export { ProgressDock } from "@/components/progress-dock";
export { WindowChromeOverlay, WindowControls } from "@/components/window-chrome";
