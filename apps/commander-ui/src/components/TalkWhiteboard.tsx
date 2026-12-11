import React, { useEffect, useRef, useState } from "react";
import { Download, Eraser, PenTool } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { TalkWhiteboardStroke } from "../types/api";

const WB_COLORS = ["#1e293b", "#2563eb", "#dc2626", "#16a34a", "#d97706", "#9333ea"];

interface TalkWhiteboardProps {
  channelName: string;
  currentUserLabel: string;
  strokes: TalkWhiteboardStroke[];
  onSaveStrokes: (next: TalkWhiteboardStroke[]) => void;
  onBroadcastStroke: (stroke: TalkWhiteboardStroke) => void;
  onBroadcastClear: () => void;
}

export const TalkWhiteboard: React.FC<TalkWhiteboardProps> = ({
  channelName,
  currentUserLabel,
  strokes,
  onSaveStrokes,
  onBroadcastStroke,
  onBroadcastClear,
}) => {
  const { tr } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [wbTool, setWbTool] = useState<"pen" | "line" | "rect">("pen");
  const [wbColor, setWbColor] = useState(WB_COLORS[1]);
  const [wbSize, setWbSize] = useState(3);
  const [, setPaintTick] = useState(0);
  const drawingStrokeRef = useRef<TalkWhiteboardStroke | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const drawList = drawingStrokeRef.current
      ? [...strokes, drawingStrokeRef.current]
      : strokes;
    for (const s of drawList) {
      if (s.points.length === 0) continue;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.size;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      if (s.tool === "pen") {
        ctx.moveTo(s.points[0].x, s.points[0].y);
        for (let i = 1; i < s.points.length; i++) {
          ctx.lineTo(s.points[i].x, s.points[i].y);
        }
        ctx.stroke();
      } else if (s.tool === "line" && s.points.length >= 2) {
        const a = s.points[0];
        const b = s.points[s.points.length - 1];
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else if (s.tool === "rect" && s.points.length >= 2) {
        const a = s.points[0];
        const b = s.points[s.points.length - 1];
        ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      }
    }
  });

  const canvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * e.currentTarget.width,
      y: ((e.clientY - rect.top) / rect.height) * e.currentTarget.height,
    };
  };

  return (
    <div className="talk-wb-panel">
      <div className="talk-wb-toolbar">
        <div className="seg-group">
          <button
            type="button"
            className={`seg-btn ${wbTool === "pen" ? "active" : ""}`}
            onClick={() => setWbTool("pen")}
          >
            <PenTool size={13} /> {tr("Toll", "Pen")}
          </button>
          <button
            type="button"
            className={`seg-btn ${wbTool === "line" ? "active" : ""}`}
            onClick={() => setWbTool("line")}
          >
            {tr("Vonal", "Line")}
          </button>
          <button
            type="button"
            className={`seg-btn ${wbTool === "rect" ? "active" : ""}`}
            onClick={() => setWbTool("rect")}
          >
            {tr("Téglalap", "Rectangle")}
          </button>
        </div>
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          {WB_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setWbColor(c)}
              style={{
                width: 18,
                height: 18,
                borderRadius: "50%",
                background: c,
                border: wbColor === c ? "2px solid var(--text)" : "none",
                cursor: "pointer",
              }}
            />
          ))}
        </div>
        <input
          type="range"
          min={1}
          max={10}
          value={wbSize}
          onChange={(e) => setWbSize(Number(e.target.value))}
        />
        <button
          type="button"
          className="btn-sm"
          onClick={() => onSaveStrokes(strokes.slice(0, -1))}
        >
          {tr("Visszavonás", "Undo")}
        </button>
        <button
          type="button"
          className="btn-sm danger"
          onClick={() => {
            onSaveStrokes([]);
            onBroadcastClear();
          }}
        >
          <Eraser size={13} /> {tr("Törlés", "Clear")}
        </button>
        <button
          type="button"
          className="btn-sm primary"
          onClick={() => {
            const url = canvasRef.current?.toDataURL("image/png");
            if (!url) return;
            const a = document.createElement("a");
            a.href = url;
            a.download = `whiteboard-${channelName}.png`;
            a.click();
          }}
        >
          <Download size={13} /> PNG
        </button>
      </div>
      <canvas
        ref={canvasRef}
        width={960}
        height={480}
        className="talk-wb-canvas"
        onPointerDown={(e) => {
          const pt = canvasCoords(e);
          drawingStrokeRef.current = {
            id: `st_${Date.now()}`,
            tool: wbTool,
            color: wbColor,
            size: wbSize,
            points: [pt],
            author: currentUserLabel,
          };
          setPaintTick((v) => v + 1);
        }}
        onPointerMove={(e) => {
          if (!drawingStrokeRef.current) return;
          drawingStrokeRef.current.points.push(canvasCoords(e));
          setPaintTick((v) => v + 1);
        }}
        onPointerUp={() => {
          const finished = drawingStrokeRef.current;
          drawingStrokeRef.current = null;
          if (!finished) return;
          const next = [...strokes, finished];
          onSaveStrokes(next);
          onBroadcastStroke(finished);
        }}
      />
    </div>
  );
};
