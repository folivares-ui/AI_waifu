import { looksLikeWeapon } from "./modelParts";

/**
 * Ajustes > Partes del modelo: show or hide each part (e.g. the weapon she holds), and give it another colour
 * (e.g. rings or eyes that came out of the conversion in the wrong colour).
 */
export function PartsPanel({
  name,
  parts,
  hidden,
  onChange,
  colors = {},
  ownColors = {},
  onColors,
}: {
  name: string;
  parts: string[];
  hidden: string[];
  onChange: (hidden: string[]) => void;
  colors?: Record<string, string>;
  ownColors?: Record<string, string>;
  onColors?: (colors: Record<string, string>) => void;
}) {
  if (parts.length === 0) return null;
  const toggle = (p: string, visible: boolean) => onChange(visible ? hidden.filter((h) => h !== p) : [...hidden, p]);
  const setColor = (p: string, c: string | undefined) => {
    const next = { ...colors };
    if (c) next[p] = c;
    else delete next[p];
    onColors?.(next);
  };
  return (
    <div className="row parts">
      <span>
        Partes del modelo
        <small>
          Desmarca lo que no quieras ver en {name} (por ejemplo, armas u objetos en las manos). Con el cuadro de color puedes cambiar el color de una parte. Se guarda para este personaje.
        </small>
      </span>
      <ul className="part-list">
        {parts.map((p) => (
          <li key={p}>
            <label>
              <input type="checkbox" checked={!hidden.includes(p)} onChange={(e) => toggle(p, e.target.checked)} />
              <span>{p}</span>
              {looksLikeWeapon(p) && <small className="tag">arma</small>}
            </label>
            {onColors && (ownColors[p] || colors[p]) && (
              <span className="part-color">
                <input type="color" aria-label={`Color de ${p}`} value={colors[p] ?? ownColors[p]} onChange={(e) => setColor(p, e.target.value)} />
                {colors[p] && (
                  <button type="button" className="link" onClick={() => setColor(p, undefined)}>
                    original
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
