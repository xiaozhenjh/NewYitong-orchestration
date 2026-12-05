import { FitMode, GlobalDefaults, TransitionType } from '../types/program';

interface DefaultsPageProps {
  defaults: GlobalDefaults;
  itemCount: number;
  onUpdateDefaults: (next: GlobalDefaults) => void;
  onApplyToAllItems: (defaults: GlobalDefaults) => void;
}

export function DefaultsPage({
  defaults,
  itemCount,
  onUpdateDefaults,
  onApplyToAllItems,
}: DefaultsPageProps) {
  const update = (patch: Partial<GlobalDefaults>) => {
    onUpdateDefaults({ ...defaults, ...patch });
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 lg:p-6 pb-20 md:pb-6">
      <div className="max-w-3xl mx-auto bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] rounded-lg divide-y divide-[#E2E8F0] dark:divide-[#2D3542]">
        <div className="p-5 flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold text-[#0F172A] dark:text-[#F3F4F6]">
            默认模板
          </h2>
          <button
            type="button"
            disabled={itemCount === 0}
            onClick={() => onApplyToAllItems(defaults)}
            className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            应用到全部节目
          </button>
        </div>

        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div>
            <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
              默认转场效果
            </label>
            <select
              value={defaults.transitionType}
              onChange={(e) => update({ transitionType: e.target.value as TransitionType })}
              className="w-full h-10 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm"
            >
              <option value="fade">淡入淡出</option>
              <option value="slide">水平滑动</option>
              <option value="dissolve">交叉溶解</option>
              <option value="none">直接切换</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
              默认转场时长（秒）
            </label>
            <div className="flex items-center gap-2">
              {[0.5, 1, 2].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => update({ transitionDuration: sec })}
                  className={`h-10 px-3 rounded-md text-xs font-mono-tabular whitespace-nowrap cursor-pointer ${
                    defaults.transitionDuration === sec
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                  }`}
                >
                  {sec}s
                </button>
              ))}
              <input
                type="number"
                min={0}
                max={5}
                step={0.1}
                value={defaults.transitionDuration}
                onChange={(e) =>
                  update({ transitionDuration: Math.max(0, Number(e.target.value) || 0) })
                }
                className="h-10 flex-1 min-w-0 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm font-mono-tabular"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
              图片与PPT默认停留（秒）
            </label>
            <input
              type="number"
              min={1}
              max={3600}
              value={defaults.imageStayDuration}
              onChange={(e) =>
                update({ imageStayDuration: Math.max(1, Number(e.target.value) || 1) })
              }
              className="w-full h-10 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm font-mono-tabular"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
              默认音量（{defaults.volume}%）
            </label>
            <div className="h-10 flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                value={defaults.volume}
                onChange={(e) => update({ volume: Number(e.target.value) })}
                className="flex-1 accent-[#2563EB]"
              />
              <span className="w-10 text-right text-sm font-mono-tabular">
                {defaults.volume}%
              </span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
              默认画面缩放
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'contain', label: '保持比例' },
                  { id: 'cover', label: '拉伸填充' },
                ] as { id: FitMode; label: string }[]
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => update({ fitMode: mode.id })}
                  className={`h-10 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer ${
                    defaults.fitMode === mode.id
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#F1F5F9] dark:bg-[#222832] text-[#475569] dark:text-[#94A3B8]'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
              默认背景填充色
            </label>
            <div className="h-10 flex items-center gap-3">
              <input
                type="color"
                value={defaults.bgColor}
                onChange={(e) => update({ bgColor: e.target.value })}
                className="w-10 h-10 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer"
              />
              <span className="text-sm font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                {defaults.bgColor}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
