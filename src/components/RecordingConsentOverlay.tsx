import { useEffect, useState } from 'react';
import { Circle } from 'lucide-react';
import { LocalRecorderSnapshot, screenRecorder } from '../services/screenRecorder';

interface RecordingConsentOverlayProps {
  onShowNotice?: (msg: string) => void;
}

export function RecordingConsentOverlay({ onShowNotice }: RecordingConsentOverlayProps) {
  const [snap, setSnap] = useState<LocalRecorderSnapshot>(() => screenRecorder.getSnapshot());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const unbind = screenRecorder.bindRemoteCommands();
    const unsub = screenRecorder.subscribe(setSnap);
    return () => {
      unsub();
      unbind();
    };
  }, []);

  const pending = snap.pendingRequest;
  if (!pending) return null;

  const handleApprove = async () => {
    setBusy(true);
    const res = await screenRecorder.approvePendingRequest();
    setBusy(false);
    if (!res.ok && res.error) {
      onShowNotice?.(res.error);
    }
  };

  return (
    <div className="fixed inset-x-0 top-4 z-[90] flex justify-center px-4 pointer-events-none">
      <div className="pointer-events-auto w-full max-w-md bg-[#181C22] border border-[#DC2626] rounded-lg px-4 py-3 flex items-center justify-between gap-3 text-[#F3F4F6]">
        <div className="flex items-center gap-2 min-w-0">
          <Circle className="w-3.5 h-3.5 text-[#DC2626] fill-[#DC2626] shrink-0" />
          <span className="text-xs font-medium truncate">
            {pending.requestedByLabel || '导播台'}请求录制画面
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => screenRecorder.rejectPendingRequest()}
            className="h-8 px-3 rounded border border-[#2D3542] bg-[#222832] hover:bg-[#2D3542] text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-40"
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleApprove()}
            className="h-8 px-3 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-medium whitespace-nowrap cursor-pointer disabled:opacity-40"
          >
            允许录制
          </button>
        </div>
      </div>
    </div>
  );
}
