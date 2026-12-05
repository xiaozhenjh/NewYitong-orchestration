import { useState } from 'react';
import { ProjectSnapshotTag, getSnapshotTagLabel } from '../types/program';
import { Modal } from './Modal';

interface NewProjectModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string, notes: string, tag: ProjectSnapshotTag) => void;
}

export function NewProjectModal({ open, onClose, onCreate }: NewProjectModalProps) {
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [tag, setTag] = useState<ProjectSnapshotTag>('draft');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onCreate(name.trim(), notes.trim(), tag);
    setName('');
    setNotes('');
    setTag('draft');
    onClose();
  };

  return (
    <Modal open={open} title="新建演出方案" onClose={onClose} maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="p-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
            方案名称
          </label>
          <input
            type="text"
            autoFocus
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：2026 年会主舞台"
            className="w-full h-10 px-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm focus:outline-none focus:border-[#2563EB]"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
            版本类型
          </label>
          <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#F1F5F9] dark:bg-[#111418] rounded-md border border-[#E2E8F0] dark:border-[#2D3542]">
            {(['draft', 'rehearsal', 'live'] as ProjectSnapshotTag[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTag(t)}
                className={`h-8 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                  tag === t
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#475569] dark:text-[#94A3B8]'
                }`}
              >
                {getSnapshotTagLabel(t)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#475569] dark:text-[#94A3B8] mb-1.5">
            演出备注
          </label>
          <textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="场地、场次或注意事项"
            className="w-full p-3 rounded-md bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-sm focus:outline-none focus:border-[#2563EB] resize-none"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!name.trim()}
            className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            创建方案
          </button>
        </div>
      </form>
    </Modal>
  );
}
