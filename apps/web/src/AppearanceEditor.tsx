import { FINISH_NAMES, type Finish, type Selection } from "./appearance";
import type { MouthPlace } from "./drawnMouth";
import type { EditTool } from "./VrmAvatar";

type Paint = Exclude<Finish, "original">;

/**
 * The floating panel of Editar apariencia: pick pieces of her model (or brush over an area), then give them a
 * colour and a finish. Clicks on her pick instead of petting her while it is open.
 */
export function AppearanceEditor({
  tool,
  onTool,
  selection,
  onClear,
  color,
  onColor,
  finish,
  onFinish,
  onApply,
  onRestore,
  canUndo,
  onUndo,
  edits,
  onReset,
  stale,
  onDiscardStale,
  onClose,
  mouth,
  onMouth,
}: {
  tool: EditTool;
  onTool: (t: EditTool) => void;
  /** Only for models with no mouth of their own: the mouth drawn over her face. */
  mouth?: { place?: MouthPlace; off: boolean; byHand: boolean; /** One metre in her head's units (the place's). */ metre?: number };
  onMouth: (m: MouthPlace | "off" | undefined) => void;
  selection: Selection;
  onClear: () => void;
  color: string;
  onColor: (c: string) => void;
  finish: Paint;
  onFinish: (f: Paint) => void;
  onApply: () => void;
  onRestore: () => void;
  canUndo: boolean;
  onUndo: () => void;
  edits: number;
  onReset: () => void;
  stale: boolean;
  onDiscardStale: () => void;
  onClose: () => void;
}) {
  const picked = [...selection.values()].reduce((n, s) => n + s.size, 0);
  const tools: [EditTool["tool"], string, string][] = [
    ["piece", "Pieza", "Un clic elige todo el trozo que tocas (otro clic lo quita)"],
    ["brush", "Pincel", "Arrastra para marcar solo una zona"],
    ["pick", "Cuentagotas", "Un clic toma el color (y el material) de lo que tocas"],
    ...(mouth ? [["mouth", "Boca", "Su modelo no tiene boca que se mueva: un clic en su cara pone ahi la boca que se abre al hablar"] as [EditTool["tool"], string, string]] : []),
  ];
  return (
    <aside className="appearance-editor" aria-label="Editar apariencia">
      <header>
        <h2>Editar apariencia</h2>
        <button type="button" className="link" onClick={onClose}>
          Listo
        </button>
      </header>
      {stale && (
        <p className="warn">
          Los retoques guardados se hicieron sobre otra version de este modelo y no encajan con el actual, asi que no se aplican.{" "}
          <button type="button" className="link" onClick={onDiscardStale}>
            Borrarlos
          </button>
        </p>
      )}
      <div className="seg" role="radiogroup" aria-label="Herramienta">
        {tools.map(([t, label, hint]) => (
          <button key={t} type="button" role="radio" aria-checked={tool.tool === t} title={hint} className={tool.tool === t ? "on" : ""} onClick={() => onTool({ ...tool, tool: t })}>
            {label}
          </button>
        ))}
      </div>
      <small className="hint">{tools.find(([t]) => t === tool.tool)?.[2]}</small>
      {tool.tool === "mouth" && mouth && (
        <>
          {mouth.place && !mouth.off && (
            <label className="line">
              <span>Ancho</span>
              <input
                type="range"
                min={0.5}
                max={8}
                step={0.1}
                value={(mouth.place.width / (mouth.metre ?? 1)) * 100}
                onChange={(e) => onMouth({ at: mouth.place!.at, width: (Number(e.target.value) / 100) * (mouth.metre ?? 1) })}
              />
              <span className="num">{((mouth.place.width / (mouth.metre ?? 1)) * 100).toFixed(1)} cm</span>
            </label>
          )}
          {!mouth.place && !mouth.off && <small className="hint">No encontre su cara para ponerla sola: haz clic donde va.</small>}
          <label className="line">
            <input type="checkbox" checked={mouth.off} onChange={(e) => onMouth(e.target.checked ? "off" : undefined)} />
            <span>Sin boca dibujada</span>
          </label>
          {mouth.byHand && (
            <div className="actions">
              <button type="button" className="btn" onClick={() => onMouth(undefined)} title="Vuelve al sitio que calcula la app">
                Ponerla sola
              </button>
            </div>
          )}
        </>
      )}
      {tool.tool === "brush" && (
        <>
          <label className="line">
            <span>Tamano</span>
            <input type="range" min={0.3} max={8} step={0.1} value={tool.brush * 100} onChange={(e) => onTool({ ...tool, brush: Number(e.target.value) / 100 })} />
            <span className="num">{(tool.brush * 100).toFixed(1)} cm</span>
          </label>
          <label className="line">
            <input type="checkbox" checked={tool.erase} onChange={(e) => onTool({ ...tool, erase: e.target.checked })} />
            <span>Quitar de la seleccion</span>
          </label>
        </>
      )}
      <div className="line">
        <span>
          {picked ? `${picked} triangulos elegidos` : "Nada elegido todavia"}
        </span>
        {picked > 0 && (
          <button type="button" className="link" onClick={onClear}>
            Limpiar
          </button>
        )}
      </div>
      <label className="line">
        <span>Color</span>
        <input type="color" value={color} onChange={(e) => onColor(e.target.value)} aria-label="Color" />
        <button type="button" className={tool.tool === "pick" ? "chip on" : "chip"} onClick={() => onTool({ ...tool, tool: "pick" })} title="Tomar un color del modelo">
          Cuentagotas
        </button>
      </label>
      <label className="line">
        <span>Material</span>
        <select value={finish} onChange={(e) => onFinish(e.target.value as Paint)}>
          {(Object.keys(FINISH_NAMES) as Paint[]).map((f) => (
            <option key={f} value={f}>
              {FINISH_NAMES[f]}
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        <button type="button" className="btn primary" disabled={!picked} onClick={onApply}>
          Aplicar a lo elegido
        </button>
        <button type="button" className="btn" disabled={!picked} onClick={onRestore} title="Lo elegido vuelve a verse como en el modelo original">
          Dejar como el original
        </button>
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={!canUndo} onClick={onUndo}>
          Deshacer
        </button>
        <button type="button" className="btn" disabled={!edits} onClick={onReset}>
          Restablecer todo
        </button>
      </div>
      <small className="hint">Los cambios se guardan solos para este personaje, en tu equipo. El archivo del modelo no se modifica.</small>
    </aside>
  );
}
