import { useEffect, useRef, useState } from "react";
import { Check, Crop, RotateCcw, X } from "lucide-react";

interface ImageCropModalProps {
  open: boolean;
  src: string;
  alt: string;
  onClose: () => void;
  onConfirmCrop: (croppedFile: File) => Promise<void>;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function ImageCropModal(props: ImageCropModalProps) {
  const { open, src, alt, onClose, onConfirmCrop } = props;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [imgBox, setImgBox] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [crop, setCrop] = useState<CropRect>({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCrop({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
    setSaving(false);
    setError(null);
  }, [open, src]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  const startDrag = (
    mode: "move" | "nw" | "ne" | "sw" | "se",
    event: React.MouseEvent
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const orig = { ...crop };
    const minFrac = 0.06;

    const onMove = (e: MouseEvent) => {
      const dx = (e.clientX - startX) / rect.width;
      const dy = (e.clientY - startY) / rect.height;
      if (mode === "move") {
        const nx = clamp01(Math.min(orig.x + dx, 1 - orig.w));
        const ny = clamp01(Math.min(orig.y + dy, 1 - orig.h));
        setCrop({ x: nx, y: ny, w: orig.w, h: orig.h });
        return;
      }
      let { x, y, w, h } = orig;
      if (mode.includes("w")) {
        const nextX = Math.max(0, Math.min(orig.x + dx, orig.x + orig.w - minFrac));
        w = orig.x + orig.w - nextX;
        x = nextX;
      }
      if (mode.includes("e")) {
        w = Math.max(minFrac, Math.min(1 - orig.x, orig.w + dx));
      }
      if (mode.includes("n")) {
        const nextY = Math.max(0, Math.min(orig.y + dy, orig.y + orig.h - minFrac));
        h = orig.y + orig.h - nextY;
        y = nextY;
      }
      if (mode.includes("s")) {
        h = Math.max(minFrac, Math.min(1 - orig.y, orig.h + dy));
      }
      setCrop({ x, y, w, h });
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleApply = async () => {
    const imgEl = imgRef.current;
    if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
    setSaving(true);
    setError(null);
    try {
      const sx = Math.round(crop.x * imgEl.naturalWidth);
      const sy = Math.round(crop.y * imgEl.naturalHeight);
      const sw = Math.max(1, Math.round(crop.w * imgEl.naturalWidth));
      const sh = Math.max(1, Math.round(crop.h * imgEl.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("浏览器 Canvas 不可用");
      ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, sw, sh);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("裁剪导出失败"))),
          "image/png"
        );
      });
      const baseName = (alt || "cropped").replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_");
      const file = new File([blob], `${baseName}_crop.png`, { type: "image/png" });
      await onConfirmCrop(file);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "图片裁剪失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop image-crop-backdrop" onClick={onClose}>
      <div className="perm-modal image-crop-modal" onClick={(e) => e.stopPropagation()}>
        <div className="perm-header">
          <div className="modal-title-stack">
            <span className="perm-title">
              <Crop size={14} /> 裁剪图片
            </span>
            <span className="modal-subtitle">拖动裁剪框或四个角点调整范围</span>
          </div>
          <button type="button" className="folio-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="image-crop-body">
          <div className="image-crop-stage" ref={stageRef}>
            <img
              ref={imgRef}
              src={src}
              alt={alt}
              crossOrigin="anonymous"
              className="image-crop-source"
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget;
                setImgBox({ w: el.naturalWidth, h: el.naturalHeight });
              }}
            />
            {imgBox.w > 0 && (
              <div
                className="image-crop-box"
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.w * 100}%`,
                  height: `${crop.h * 100}%`
                }}
                onMouseDown={(e) => startDrag("move", e)}
              >
                <span className="crop-handle nw" onMouseDown={(e) => startDrag("nw", e)} />
                <span className="crop-handle ne" onMouseDown={(e) => startDrag("ne", e)} />
                <span className="crop-handle sw" onMouseDown={(e) => startDrag("sw", e)} />
                <span className="crop-handle se" onMouseDown={(e) => startDrag("se", e)} />
              </div>
            )}
          </div>
          {error && <div className="login-error">{error}</div>}
        </div>

        <div className="perm-footer">
          <button
            type="button"
            className="modal-link-btn"
            style={{ marginRight: "auto" }}
            onClick={() => setCrop({ x: 0, y: 0, w: 1, h: 1 })}
          >
            <RotateCcw size={13} />
            <span>全选原图</span>
          </button>
          <button type="button" className="popover-btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="popover-btn primary"
            disabled={saving || imgBox.w === 0}
            onClick={() => void handleApply()}
          >
            <Check size={13} />
            <span>{saving ? "保存中..." : "应用裁剪"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
