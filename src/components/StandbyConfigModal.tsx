import { StandbyClockStyle, StandbyConfig } from '../types/program';
import { Modal } from './Modal';
import { StandbyClockView } from './StandbyClockView';

interface StandbyConfigModalProps {
  open: boolean;
  config: StandbyConfig;
  onClose: () => void;
  onChange: (next: StandbyConfig) => void;
}

const BG_SWATCHES = ['#0B0E14', '#000000', '#0F172A', '#1E293B', '#18181B', '#FFFFFF'];
const TEXT_SWATCHES = ['#F8FAFC', '#E2E8F0', '#94A3B8', '#0F172A', '#2563EB', '#F59E0B'];

export function StandbyConfigModal({
  open,
  config,
  onClose,
  onChange,
}: StandbyConfigModalProps) {
  const update = (patch: Partial<StandbyConfig>) => {
    onChange({ ...config, ...patch });
  };

  return (
    <Modal open={open} title="待机画面配置" onClose={onClose} maxWidthClass="max-w-3xl">
      <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Live Preview */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            大屏待机效果预览
          </div>
          <div className="aspect-video rounded-md overflow-hidden border border-[#E2E8F0] dark:border-[#2D3542]">
            <StandbyClockView config={config} compact />
          </div>
        </div>

        {/* Config Form */}
        <div className="space-y-4">
          {/* Background Solid Color */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
              纯色背景
            </label>
            <div className="flex items-center gap-2">
              {BG_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => update({ bgColor: hex })}
                  className={`w-7 h-7 rounded border cursor-pointer ${
                    config.bgColor.toLowerCase() === hex.toLowerCase()
                      ? 'border-[#2563EB] ring-2 ring-[#2563EB]/40'
                      : 'border-[#CBD5E1] dark:border-[#334155]'
                  }`}
                  style={{ backgroundColor: hex }}
                  aria-label={hex}
                />
              ))}
              <input
                type="color"
                value={config.bgColor}
                onChange={(e) => update({ bgColor: e.target.value })}
                className="w-8 h-7 p-0 border border-[#E2E8F0] dark:border-[#2D3542] rounded bg-transparent cursor-pointer"
              />
            </div>
          </div>

          {/* Clock Text Color */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
              时钟文字颜色
            </label>
            <div className="flex items-center gap-2">
              {TEXT_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => update({ textColor: hex })}
                  className={`w-7 h-7 rounded border cursor-pointer ${
                    config.textColor.toLowerCase() === hex.toLowerCase()
                      ? 'border-[#2563EB] ring-2 ring-[#2563EB]/40'
                      : 'border-[#CBD5E1] dark:border-[#334155]'
                  }`}
                  style={{ backgroundColor: hex }}
                  aria-label={hex}
                />
              ))}
              <input
                type="color"
                value={config.textColor}
                onChange={(e) => update({ textColor: e.target.value })}
                className="w-8 h-7 p-0 border border-[#E2E8F0] dark:border-[#2D3542] rounded bg-transparent cursor-pointer"
              />
            </div>
          </div>

          {/* Clock Style */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
              时钟样式
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'modern', label: '现代等宽' },
                  { id: 'minimal', label: '极简细线' },
                  { id: 'dual', label: '双行大字' },
                ] as { id: StandbyClockStyle; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => update({ clockStyle: opt.id })}
                  className={`h-8 px-2 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                    config.clockStyle === opt.id
                      ? 'bg-[#2563EB] border-[#2563EB] text-white'
                      : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Seconds & Date Toggles */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => update({ showSeconds: !config.showSeconds })}
              className={`h-8 px-3 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                config.showSeconds
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
              }`}
            >
              {config.showSeconds ? '显示秒数' : '隐藏秒数'}
            </button>
            <button
              type="button"
              onClick={() => update({ showDate: !config.showDate })}
              className={`h-8 px-3 rounded border text-xs font-medium whitespace-nowrap cursor-pointer ${
                config.showDate
                  ? 'bg-[#2563EB] border-[#2563EB] text-white'
                  : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832]'
              }`}
            >
              {config.showDate ? '显示日期' : '隐藏日期'}
            </button>
          </div>

          {/* Custom Waiting Prompt */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] block">
              等待提示语
            </label>
            <input
              type="text"
              maxLength={80}
              value={config.promptText}
              onChange={(e) => update({ promptText: e.target.value })}
              placeholder="留空则不显示提示语"
              className="w-full h-9 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs focus:outline-none focus:border-[#2563EB]"
            />
          </div>
        </div>
      </div>
    </Modal>
  );
}
