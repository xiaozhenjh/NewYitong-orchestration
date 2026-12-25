import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Film,
  Image as ImageIcon,
  Layers,
  Music,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  MediaAsset,
  MediaAssetType,
  formatDurationCompact,
} from '../types/program';

interface MediaLibraryModalProps {
  open: boolean;
  assets: MediaAsset[];
  hasActiveProgram: boolean;
  onClose: () => void;
  onUploadFiles: (files: FileList) => Promise<void>;
  onRenameAsset: (id: string, name: string) => void;
  onDeleteAsset: (id: string) => void;
  onAddLayerToCurrent: (asset: MediaAsset) => void;
  onCreateProgramFromAsset: (asset: MediaAsset) => void;
  onTranscodeAsset?: (asset: MediaAsset) => void;
}

export function MediaLibraryModal({
  open,
  assets,
  hasActiveProgram,
  onClose,
  onUploadFiles,
  onRenameAsset,
  onDeleteAsset,
  onAddLayerToCurrent,
  onCreateProgramFromAsset,
  onTranscodeAsset,
}: MediaLibraryModalProps) {
  const [filterType, setFilterType] = useState<'all' | MediaAssetType>('all');
  const [search, setSearch] = useState('');
  const [uploading, setUploading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      await onUploadFiles(files);
    } finally {
      setUploading(false);
    }
  };

  const filtered = assets.filter((a) => {
    if (filterType !== 'all' && a.type !== filterType) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      a.name.toLowerCase().includes(q) || a.fileName.toLowerCase().includes(q)
    );
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center p-0 sm:p-4 bg-black/60 select-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="素材库"
        className="w-full h-full sm:h-auto sm:max-w-5xl sm:max-h-[88vh] flex flex-col bg-[#FFFFFF] dark:bg-[#181C22] border-0 sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-none sm:rounded-lg overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="h-12 px-4 sm:px-5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {/* Mobile Back Button */}
            <button
              type="button"
              onClick={onClose}
              aria-label="返回"
              className="sm:hidden w-8 h-8 -ml-1 rounded flex items-center justify-center text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
              素材库
            </span>
            <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
              {assets.length} 项
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploading ? '上传中' : '上传素材'}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,image/*,audio/*"
              multiple
              className="hidden"
              onChange={(e) => {
                void handleFiles(e.target.files);
                e.target.value = '';
              }}
            />

            {/* Desktop Close Icon Button */}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="hidden sm:flex w-8 h-8 rounded items-center justify-center text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter and Search Bar */}
        <div className="px-4 sm:px-5 py-2.5 border-b border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#14181F] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1 p-0.5 bg-[#FFFFFF] dark:bg-[#1E293B] rounded border border-[#E2E8F0] dark:border-[#2D3542] overflow-x-auto">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'video', label: '视频' },
                { id: 'image', label: '图片' },
                { id: 'audio', label: '音频' },
                { id: 'song', label: '歌曲组合' },
              ] as { id: 'all' | MediaAssetType; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterType(tab.id)}
                className={`h-7 px-3 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  filterType === tab.id
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#475569] dark:text-[#94A3B8]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索素材名称"
              className="w-full h-8 pl-8 pr-3 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs focus:outline-none focus:border-[#2563EB]"
            />
          </div>
        </div>

        {/* Content Area */}
        <div
          className="flex-1 overflow-y-auto p-4 sm:p-5"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void handleFiles(e.dataTransfer.files);
          }}
        >
          {filtered.length === 0 ? (
            <div className="py-20 border border-dashed border-[#CBD5E1] dark:border-[#334155] rounded-lg text-center">
              <p className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                {assets.length === 0 ? '素材库暂无文件' : '无匹配素材'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {filtered.map((asset) => {
                const isEditing = editingId === asset.id;
                return (
                  <div
                    key={asset.id}
                    className="bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md overflow-hidden flex flex-col"
                  >
                    <div className="aspect-video bg-[#0A0C10] flex items-center justify-center overflow-hidden">
                      {asset.thumbnailDataUrl ? (
                        <img
                          src={asset.thumbnailDataUrl}
                          alt={asset.name}
                          className="w-full h-full object-contain"
                        />
                      ) : asset.type === 'video' ? (
                        <Film className="w-6 h-6 text-[#64748B]" />
                      ) : asset.type === 'audio' ? (
                        <Music className="w-6 h-6 text-[#16A34A]" />
                      ) : asset.type === 'song' ? (
                        <Music className="w-6 h-6 text-[#2563EB]" />
                      ) : (
                        <ImageIcon className="w-6 h-6 text-[#64748B]" />
                      )}
                    </div>

                    <div className="p-2.5 space-y-2 flex-1 flex flex-col justify-between">
                      <div>
                        {isEditing ? (
                          <input
                            type="text"
                            autoFocus
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onBlur={() => {
                              if (editingName.trim()) {
                                onRenameAsset(asset.id, editingName.trim());
                              }
                              setEditingId(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                if (editingName.trim()) {
                                  onRenameAsset(asset.id, editingName.trim());
                                }
                                setEditingId(null);
                              } else if (e.key === 'Escape') {
                                setEditingId(null);
                              }
                            }}
                            className="w-full h-7 px-2 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#2563EB] text-xs"
                          />
                        ) : (
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                              {asset.name}
                            </span>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                title="重命名"
                                onClick={() => {
                                  setEditingId(asset.id);
                                  setEditingName(asset.name);
                                }}
                                className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F3F4F6] cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                title="删除"
                                onClick={() => onDeleteAsset(asset.id)}
                                className="w-6 h-6 rounded flex items-center justify-center text-[#64748B] hover:text-[#DC2626] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mt-0.5 flex items-center gap-1.5">
                          <span>
                            {asset.type === 'video'
                              ? '视频'
                              : asset.type === 'audio'
                              ? '音频'
                              : asset.type === 'song'
                              ? '歌曲组合'
                              : '图片'}
                          </span>
                          {(asset.type === 'video' || asset.type === 'audio' || asset.type === 'song') &&
                          asset.duration ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatDurationCompact(asset.duration)}</span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 pt-1">
                        {hasActiveProgram && (
                          <button
                            type="button"
                            onClick={() => {
                              onAddLayerToCurrent(asset);
                              onClose();
                            }}
                            className="flex-1 h-7 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                          >
                            <Layers className="w-3 h-3" />
                            <span>置入图层</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onCreateProgramFromAsset(asset);
                            onClose();
                          }}
                          className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] text-[11px] font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>建节目</span>
                        </button>
                        {asset.type === 'video' && onTranscodeAsset && (
                          <button
                            type="button"
                            onClick={() => onTranscodeAsset(asset)}
                            className="h-7 px-2 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#222832] hover:border-[#2563EB] text-[11px] font-medium flex items-center justify-center whitespace-nowrap cursor-pointer"
                          >
                            转码
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
