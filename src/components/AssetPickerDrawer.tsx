import { useRef, useState } from 'react';
import {
  Check,
  Film,
  GripHorizontal,
  Image as ImageIcon,
  Layers,
  Music,
  Plus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { MediaAsset, MediaAssetType, formatDurationCompact } from '../types/program';

interface AssetPickerDrawerProps {
  open: boolean;
  assets: MediaAsset[];
  hasActiveProgram: boolean;
  onClose: () => void;
  onUploadFiles: (files: FileList) => Promise<void>;
  onAddAssetsAsLayers: (assets: MediaAsset[]) => void;
  onCreateProgramFromAssets: (assets: MediaAsset[]) => void;
  onOpenFullLibrary?: () => void;
}

export function AssetPickerDrawer({
  open,
  assets,
  hasActiveProgram,
  onClose,
  onUploadFiles,
  onAddAssetsAsLayers,
  onCreateProgramFromAssets,
  onOpenFullLibrary,
}: AssetPickerDrawerProps) {
  const [filterType, setFilterType] = useState<'all' | MediaAssetType>('all');
  const [search, setSearch] = useState('');
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const toggleSelect = (id: string) => {
    setSelectedAssetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const filtered = assets.filter((a) => {
    if (filterType !== 'all' && a.type !== filterType) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return a.name.toLowerCase().includes(q) || a.fileName.toLowerCase().includes(q);
  });

  const selectedAssets = assets.filter((a) => selectedAssetIds.includes(a.id));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4 select-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Drawer Container: Half-screen slide-up on mobile, modal-like on desktop */}
      <div className="w-full sm:max-w-3xl max-h-[78vh] sm:max-h-[82vh] flex flex-col bg-[#FFFFFF] dark:bg-[#181C22] border-t sm:border border-[#E2E8F0] dark:border-[#2D3542] rounded-t-2xl sm:rounded-lg overflow-hidden shadow-2xl">
        {/* Mobile Pull Handle */}
        <div className="sm:hidden pt-2 pb-1 flex justify-center">
          <div className="w-10 h-1 bg-[#CBD5E1] dark:bg-[#475569] rounded-full" />
        </div>

        {/* Header */}
        <div className="h-12 px-4 sm:px-5 border-b border-[#E2E8F0] dark:border-[#2D3542] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
              素材选择
            </span>
            <span className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
              {selectedAssetIds.length > 0 ? `已选 ${selectedAssetIds.length}` : `共 ${assets.length}`}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenFullLibrary && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenFullLibrary();
                }}
                className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] text-xs font-medium text-[#475569] dark:text-[#94A3B8] whitespace-nowrap cursor-pointer"
              >
                管理素材
              </button>
            )}

            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploading ? '上传中' : '上传'}</span>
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

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="w-8 h-8 rounded flex items-center justify-center text-[#64748B] dark:text-[#94A3B8] hover:bg-[#F1F5F9] dark:hover:bg-[#222832] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter & Search Bar */}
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
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilterType(t.id)}
                className={`h-7 px-2.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  filterType === t.id
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#64748B] dark:text-[#94A3B8]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative w-full sm:w-48">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索名称"
                className="w-full h-8 pl-8 pr-2.5 rounded bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] text-xs focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <button
              type="button"
              onClick={() =>
                setSelectedAssetIds((prev) =>
                  prev.length === filtered.length ? [] : filtered.map((a) => a.id)
                )
              }
              className="h-8 px-2.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              {selectedAssetIds.length === filtered.length && filtered.length > 0
                ? '取消全选'
                : '全选'}
            </button>
          </div>
        </div>

        {/* Asset Grid (Supports multi-select & dragging onto stage) */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {filtered.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6]">
                {assets.length === 0 ? '暂无素材，请先上传' : '无匹配素材'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {filtered.map((asset) => {
                const isSelected = selectedAssetIds.includes(asset.id);
                return (
                  <div
                    key={asset.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-xinyitong-asset', asset.id);
                    }}
                    onClick={() => toggleSelect(asset.id)}
                    className={`group relative rounded-md border overflow-hidden cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[#2563EB] bg-[#EFF6FF] dark:bg-[#1E293B]'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] hover:border-[#94A3B8]'
                    }`}
                  >
                    <div className="aspect-video bg-[#0A0C10] flex items-center justify-center relative overflow-hidden">
                      {asset.thumbnailDataUrl ? (
                        <img
                          src={asset.thumbnailDataUrl}
                          alt={asset.name}
                          className="w-full h-full object-contain pointer-events-none"
                        />
                      ) : asset.type === 'video' ? (
                        <Film className="w-5 h-5 text-[#64748B]" />
                      ) : asset.type === 'audio' ? (
                        <Music className="w-5 h-5 text-[#16A34A]" />
                      ) : asset.type === 'song' ? (
                        <Music className="w-5 h-5 text-[#2563EB]" />
                      ) : (
                        <ImageIcon className="w-5 h-5 text-[#64748B]" />
                      )}

                      {/* Selection Checkmark */}
                      <div
                        className={`absolute top-1.5 right-1.5 w-5 h-5 rounded flex items-center justify-center border ${
                          isSelected
                            ? 'bg-[#2563EB] border-[#2563EB] text-white'
                            : 'bg-black/50 border-white/60 text-transparent group-hover:text-white/40'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                      </div>
                    </div>

                    <div className="p-2 space-y-0.5">
                      <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                        {asset.name}
                      </div>
                      <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8] flex items-center gap-1.5">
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
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-3 sm:px-5 sm:py-3 border-t border-[#E2E8F0] dark:border-[#2D3542] bg-[#FFFFFF] dark:bg-[#181C22] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
            已选 {selectedAssetIds.length} 项
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={selectedAssetIds.length === 0}
              onClick={() => {
                onCreateProgramFromAssets(selectedAssets);
                onClose();
              }}
              className="h-9 px-3.5 rounded border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] disabled:opacity-40 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建节目</span>
            </button>

            {hasActiveProgram && (
              <button
                type="button"
                disabled={selectedAssetIds.length === 0}
                onClick={() => {
                  onAddAssetsAsLayers(selectedAssets);
                  onClose();
                }}
                className="h-9 px-4 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>置入图层</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
