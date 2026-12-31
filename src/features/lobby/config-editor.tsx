"use client";
import { useId, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { DEFAULT_CATEGORIES, validateCategory, type GameConfig } from "./model";
export function ConfigEditor({ value, onChange, disabled = false }: { value: GameConfig; onChange: (value: GameConfig) => void; disabled?: boolean }) {
  const id = useId();
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");
  function toggle(name: string) {
    onChange({ ...value, categories: value.categories.includes(name) ? value.categories.filter(c => c !== name) : [...value.categories, name] });
  }
  function add() {
    const name = custom.trim();
    if (!validateCategory(name)) { setError("Внеси 2–24 знаци: букви, бројки, празно место или цртичка."); return; }
    if (value.categories.some(c => c.toLowerCase() === name.toLowerCase())) { setError("Оваа категорија веќе е избрана."); return; }
    if (value.categories.length >= 12) { setError("Дозволени се најмногу 12 категории."); return; }
    onChange({ ...value, categories: [...value.categories, name] }); setCustom(""); setError("");
  }
  return <fieldset className="config-editor" disabled={disabled}><legend className="sr-only">Поставки за играта</legend>
    <div className="config-grid">
      <div><label htmlFor={`${id}-validation`}>Проверка на одговори</label><select id={`${id}-validation`} value="manual" disabled><option value="manual">Рачна проверка</option></select><p className="field-hint">Споредете ги одговорите и сами доделете поени по секоја рунда.</p></div>
      <fieldset><legend>Број на рунди</legend><div className="choice-row">{[3,5,10,15].map(rounds => <button type="button" key={rounds} aria-pressed={value.rounds === rounds} onClick={() => onChange({ ...value, rounds })}>{rounds}</button>)}</div></fieldset>
      <fieldset><legend>Време по рунда</legend><div className="choice-row">{[30,60,90,120].map(duration => <button type="button" key={duration} aria-pressed={value.duration === duration} onClick={() => onChange({ ...value, duration })}>{duration}<small> сек.</small></button>)}</div></fieldset>
      <fieldset><legend>Режим на игра</legend><div className="choice-row modes"><button type="button" aria-pressed={value.mode === "stop"} onClick={() => onChange({ ...value, mode: "stop" })}>Класичен СТОП</button><button type="button" aria-pressed={value.mode === "timed"} onClick={() => onChange({ ...value, mode: "timed" })}>На време</button></div></fieldset>
      <div className="capacity-field"><label htmlFor={`${id}-capacity`}>Максимум играчи <strong>{value.maxPlayers}</strong></label><input id={`${id}-capacity`} type="range" min={2} max={12} step={1} value={value.maxPlayers} onChange={e => onChange({ ...value, maxPlayers: Number(e.target.value) })} /><div><span>2 играчи</span><span>12 играчи</span></div></div>
    </div>
    <div className="category-heading"><h3>Категории</h3><span>{value.categories.length}/12 избрани</span></div>
    <p className="field-hint">Избери ги омилените или додај свој предизвик.</p>
    <div className="category-options">{DEFAULT_CATEGORIES.map(name => <button type="button" key={name} aria-pressed={value.categories.includes(name)} disabled={!value.categories.includes(name) && value.categories.length >= 12} onClick={() => toggle(name)}>{value.categories.includes(name) ? <Check size={15} /> : <Plus size={15} />}{name}</button>)}
      {value.categories.filter(c => !DEFAULT_CATEGORIES.includes(c)).map(name => <button type="button" key={name} aria-label={`Отстрани ${name}`} aria-pressed="true" onClick={() => toggle(name)}>{name}<X size={15} /></button>)}
    </div>
    <label className="sr-only" htmlFor={`${id}-custom`}>Нова категорија</label><div className="custom-category"><input id={`${id}-custom`} placeholder="Твоја категорија..." value={custom} maxLength={24} onChange={e => { setCustom(e.target.value); setError(""); }} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); add(); } }} aria-describedby={error ? `${id}-error` : undefined} /><button type="button" onClick={add}><Plus size={18} /> Додај</button></div>
    {error && <p className="form-error" id={`${id}-error`} role="alert">{error}</p>}
  </fieldset>;
}
