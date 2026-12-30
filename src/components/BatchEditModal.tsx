import { useState } from 'react';
import { GlobalDefaults, TransitionType } from '../types/program';
import { Modal } from './Modal';

interface BatchEditModalProps {
  open: boolean;
  selectedCount: number;
  defaults: GlobalDefaults;
  onClose: () => void;
  onApplyTransition: (type: TransitionType, duration: number) => void;
  onApplyVolume: (volume: number) => void;
  onApplyAutoNext?: (autoNext: boolean) => void;
  onBatchDelete: () => void;
}

export function BatchEditModal({
  open,
  selectedCount,
  defaults,
  onClose,
  onApplyTransition,
  onApplyVolume,
  onApplyAutoNext,
  onBatchDelete,
}: BatchEditModalProps) {
  const [transitionType, setTransitionType] = useState<TransitionType>(defaults.transitionType);
  const [transitionDuration, setTransitionDuration] = useState<number>(defaults.transitionDuration);
  const [volume, setVolume] = useState<number>(defaults.volume);

  return (
    <Modal
      open={open}
      title={`批量设置（已选 ${selectedCount} 条）`}
      onClose={onClose}
      maxWidthClass="max-w-md"
    >
      <div className="p-5 space-y-5">
        <div className="space-y-2.5">
          <div className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
            统一修改转场
          </div>
          <div className="flex items-center gap-2">
            <select
              value={transitionType}
              onChange={(e) => setTransitionType(e.target.value as TransitionType)}
              className="h-9 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs flex-1"
            >
              <option value="fade">淡入淡出</option>
              <option value="slide">水平滑动</option>
              <option value="dissolve">交叉溶解</option>
              <option value="none">直接切换</option>
            </select>
            <input
              type="number"
              min={0}
              max={5}
              step={0.5}
              value={transitionDuration}
              onChange={(e) => setTransitionDuration(Math.max(0, Number(e.target.value) || 0))}
              className="h-9 w-20 px-2.5 rounded bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-mono-tabular"
            />
            <button
              type="button"
              disabled={selectedCount === 0}
              onClick={() => {
                onApplyTransition(transitionType, transitionDuration);
                onClose();
              }}
              className="h-9 px-3.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              应用转场
            </button>
          </div>
        </div>

        <div className="border-t border-[#E2E8F0] dark:border-[#2D3542] pt-4 space-y-2.5">
          <div className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
            统一调整音量
          </div>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="flex-1 accent-[#2563EB]"
            />
            <span className="w-10 text-right text-xs font-mono-tabular">{volume}%</span>
            <button
              type="button"
              disabled={selectedCount === 0}
              onClick={() => {
                onApplyVolume(volume);
                onClose();
              }}
              className="h-9 px-3.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              应用音量
            </button>
          </div>
        </div>

        {onApplyAutoNext && (
          <div className="border-t border-[#E2E8F0] dark:border-[#2D3542] pt-4 space-y-2.5">
            <div className="text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]">
              切换方式
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={() => {
                  onApplyAutoNext(false);
                  onClose();
                }}
                className="h-9 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                设为不自动切换
              </button>
              <button
                type="button"
                disabled={selectedCount === 0}
                onClick={() => {
                  onApplyAutoNext(true);
                  onClose();
                }}
                className="h-9 px-3 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium whitespace-nowrap cursor-pointer"
              >
                设为自动下一项
              </button>
            </div>
          </div>
        )}

        <div className="border-t border-[#E2E8F0] dark:border-[#2D3542] pt-4 flex items-center justify-between">
          <button
            type="button"
            disabled={selectedCount === 0}
            onClick={() => {
              onBatchDelete();
              onClose();
            }}
            className="h-9 px-3.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            删除所选
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>
    </Modal>
  );
}
