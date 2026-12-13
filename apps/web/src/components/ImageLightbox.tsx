import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";

export interface LightboxImageItem {
  src: string;
  alt: string;
}

interface ImageLightboxProps {
  images: LightboxImageItem[];
  activeIndex: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}

export function ImageLightbox(props: ImageLightboxProps) {
  const { images, activeIndex, onChangeIndex, onClose } = props;
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const current = images[activeIndex] ?? images[0];

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [activeIndex, current?.src]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft" && images.length > 1) {
        event.preventDefault();
        onChangeIndex((activeIndex - 1 + images.length) % images.length);
      } else if (event.key === "ArrowRight" && images.length > 1) {
        event.preventDefault();
        onChangeIndex((activeIndex + 1) % images.length);
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setScale((prev) => Math.min(3, Number((prev + 0.25).toFixed(2))));
      } else if (event.key === "-") {
        event.preventDefault();
        setScale((prev) => Math.max(0.5, Number((prev - 0.25).toFixed(2))));
      } else if (event.key === "0") {
        event.preventDefault();
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeIndex, images.length, onChangeIndex]);

  if (!current) return null;

  return (
    <div
      className="lightbox-backdrop"
      onClick={onClose}
      onWheel={(event) => {
        event.preventDefault();
        const delta = event.deltaY < 0 ? 0.15 : -0.15;
        setScale((prev) => Math.min(3, Math.max(0.5, Number((prev + delta).toFixed(2)))));
      }}
      onMouseMove={(event) => {
        if (!dragging) return;
        setOffset({
          x: dragging.origX + (event.clientX - dragging.startX),
          y: dragging.origY + (event.clientY - dragging.startY)
        });
      }}
      onMouseUp={() => setDragging(null)}
      onMouseLeave={() => setDragging(null)}
    >
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="lightbox-tool-btn"
          title="缩小 (-)"
          onClick={() => setScale((prev) => Math.max(0.5, Number((prev - 0.25).toFixed(2))))}
        >
          <ZoomOut size={15} />
        </button>
        <span className="lightbox-zoom-label">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          className="lightbox-tool-btn"
          title="放大 (+)"
          onClick={() => setScale((prev) => Math.min(3, Number((prev + 0.25).toFixed(2))))}
        >
          <ZoomIn size={15} />
        </button>
        <button
          type="button"
          className="lightbox-tool-btn"
          title="重置缩放 (0)"
          onClick={() => {
            setScale(1);
            setOffset({ x: 0, y: 0 });
          }}
        >
          <RotateCcw size={14} />
        </button>
        {images.length > 1 && (
          <span className="lightbox-counter">
            {activeIndex + 1} / {images.length}
          </span>
        )}
        <button
          type="button"
          className="lightbox-tool-btn"
          onClick={onClose}
          aria-label="关闭预览"
        >
          <X size={16} />
        </button>
      </div>

      {images.length > 1 && (
        <>
          <button
            type="button"
            className="lightbox-nav prev"
            aria-label="上一张"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex((activeIndex - 1 + images.length) % images.length);
            }}
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            className="lightbox-nav next"
            aria-label="下一张"
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex((activeIndex + 1) % images.length);
            }}
          >
            <ChevronRight size={22} />
          </button>
        </>
      )}

      <img
        src={current.src}
        alt={current.alt}
        draggable={false}
        className={`lightbox-img ${dragging ? "dragging" : ""}`}
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          cursor: scale > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in"
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (scale === 1) {
            setScale(1.75);
          }
        }}
        onMouseDown={(event) => {
          event.stopPropagation();
          if (scale <= 1) return;
          setDragging({
            startX: event.clientX,
            startY: event.clientY,
            origX: offset.x,
            origY: offset.y
          });
        }}
      />
      {current.alt && <div className="lightbox-caption">{current.alt}</div>}
    </div>
  );
}
