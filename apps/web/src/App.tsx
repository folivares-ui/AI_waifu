import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { encodeWav, looksLikeEcho, matchName, resample, type Emotion, type Gesture, type ScreenImage } from "@waifu/core";
import { ApprovalCard } from "./ApprovalCard";
import { AvatarStage } from "./AvatarStage";
import { GESTURE_EMOJI, GestureCamera } from "./gestures";
import { CameraIcon, CloseIcon, EyeIcon, GearIcon, MicIcon, RoseIcon, ScreenIcon, SendIcon, StopIcon, VideoIcon, HistoryIcon } from "./icons";
import { startMic, type MicHandle } from "./mic";
import { getAppearance, getHiddenParts, saveAppearance, savePartColors, savePersonal, saveHiddenParts, transcribe, type SavedAppearance } from "./net";
import { AppearanceEditor } from "./AppearanceEditor";
import type { MouthPlace } from "./drawnMouth";
import { toRanges, type AppearanceEdit, type Finish, type Selection } from "./appearance";
import type { EditTool } from "./VrmAvatar";
import { ClipPlayer } from "./player";
import { ScreenShare } from "./screen";
import { storedSpeechLang, useSoul } from "./useSoul";
import { DialogBox } from "./DialogBox";
import { CharacterPicker } from "./Characters";
import { GrowthPanel } from "./GrowthPanel";
import { PartsPanel } from "./PartsPanel";
import { hiddenOrDefault } from "./modelParts";
import { addLine, markStarted, revealStale, type Dialog } from "./dialog";
import { Listener, Speaker, sttSupported } from "./voice";

const ECHO_WINDOW_MS = 1200; // after she stops talking, treat mic input with extra suspicion

export function App() {
  const [emotion, setEmotion] = useState<Emotion>("neutral");
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [headphones, setHeadphones] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<string>();
  const [voiceHint, setVoiceHint] = useState<string>();
  // problems the avatar finds in a model (e.g. a re-rigged file whose body lies down)
  useEffect(() => {
    const on = (e: Event) => setVoiceHint((e as CustomEvent<string>).detail);
    window.addEventListener("waifu:avatar-problem", on);
    return () => window.removeEventListener("waifu:avatar-problem", on);
  }, []);
  const voiceWarned = useRef(false);
  const [chosenSpokenLang, setSpokenLang] = useState(storedSpeechLang);
  const spokenLangRef = useRef("es-ES");
  const [status, setStatus] = useState("");
  const [text, setText] = useState("");
  const [micError, setMicError] = useState<string>();
  const [sharing, setSharing] = useState(false);
  const [watching, setWatching] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [lastGesture, setLastGesture] = useState<Gesture>();
  const camera = useRef<GestureCamera | undefined>(undefined);
  const previewRef = useRef<HTMLDivElement>(null);
  const screen = useRef<ScreenShare | undefined>(undefined);
  const watchRef = useRef(false);
  watchRef.current = watching;

  const speaker = useRef<Speaker | undefined>(undefined);
  const player = useRef<ClipPlayer | undefined>(undefined);
  const listener = useRef<Listener | undefined>(undefined);
  const mic = useRef<MicHandle | undefined>(undefined);
  const headphonesRef = useRef(false);
  headphonesRef.current = headphones;
  const spoken = useRef<string[]>([]); // what she said recently, for the echo guard
  const rememberSpoken = (t: string) => (spoken.current = [...spoken.current.slice(-5), t]);

  // Visual-novel dialog box: each sentence appears when she starts saying it.
  const [dialog, setDialog] = useState<Dialog>({ turn: -1, lines: [] });
  const dialogRef = useRef(dialog);
  const updateDialog = (f: (d: Dialog) => Dialog) => {
    dialogRef.current = f(dialogRef.current);
    setDialog(dialogRef.current);
  };
  const pushLine = (turn: number, text: string, speech: string | undefined) => {
    let key = 0;
    updateDialog((d) => {
      const r = addLine(d, turn, text, speech, Date.now());
      key = r.key;
      return r.dialog;
    });
    return key;
  };
  const started = (key: number) => updateDialog((d) => markStarted(d, key));
  const [historyOpen, setHistoryOpen] = useState(false);

  const getPlayer = () =>
    (player.current ??= new ClipPlayer({
      onStart: (c) => {
        setEmotion(c.emotion);
        setSpeaking(true);
        rememberSpoken(c.text);
        if (c.key) started(c.key);
      },
      onIdle: () => setSpeaking(false),
    }));
  const busy = () => !!player.current?.playing || speaker.current?.busy === true;
  const stopSpeech = () => {
    player.current?.stop();
    speaker.current?.cancel();
    // What she did not get to say is not shown either.
    updateDialog((d) => ({ ...d, lines: d.lines.filter((l) => l.started) }));
  };

  const soul = useSoul({
    // The text stays on screen (subtitles); what she says aloud may be another language (e.g. Japanese).
    onSentence: (t, e, speech, turnId) => {
      setEmotion(e);
      rememberSpoken(t);
      if (speech?.say) rememberSpoken(speech.say);
      const key = pushLine(turnId, t, speech?.say);
      if (speech && !speech.say) return; // shown but not spoken (it could not be said in her language)
      const ok = speaker.current?.speak(speech?.say ?? t, speech?.lang, () => started(key));
      if (ok !== true) started(key);
      if (ok === false && speech?.lang && !voiceWarned.current) {
        voiceWarned.current = true;
        setVoiceHint(
          speech.lang.startsWith("ja")
            ? "No hay una voz japonesa instalada en este equipo. En Windows: Configuracion > Hora e idioma > Voz > Agregar voces > Japones. (Las voces 'en linea' del navegador estan desactivadas por privacidad.)"
            : `No hay una voz instalada para ${speech.lang}.`,
        );
      }
    },
    // Without audio output, speak the sentence with the system voice (if any) instead of losing it.
    onAudio: (clip) => {
      clip.key = pushLine(clip.turnId ?? -1, clip.text, clip.speech);
      if (getPlayer().available) getPlayer().enqueue(clip);
      else if (speaker.current?.speak(clip.speech ?? clip.text, clip.speech ? spokenLangRef.current : undefined, () => started(clip.key!)) !== true) started(clip.key);
    },
    onInterruptedDone: stopSpeech,
    // The soul asked to look: answer only if the user is sharing (the capture itself is always the user's choice).
    onScreenRequest: (id) => {
      const img = screen.current?.capture();
      if (img) soul.sendScreenFrame(id, img);
      else soul.sendScreenFrame(id, undefined, "not_sharing");
    },
  });
  const { caps, voice } = soul;
  // Privacy: the browser's own speech recognition sends your audio to Google/Microsoft, and its "online" voices
  // send her sentences there. Online voices are off unless you allow them; in PRIVACY=local mode both are off.
  const browserSttAllowed = sttSupported && !caps.privateMode;
  // Drawn outlines around her (cel-shading style): on unless you turn them off (remembered in this browser).
  const [outline, setOutline] = useState(() => {
    try {
      return localStorage.getItem("waifu_outline") !== "0";
    } catch {
      return true;
    }
  });
  // "Sombreado anime" (hard two-tone light, rim light) for every character: off unless you turn it on.
  const [animeShading, setAnimeShading] = useState(() => {
    try {
      return localStorage.getItem("waifu_anime_shading") === "1";
    } catch {
      return false;
    }
  });
  const [onlineVoices, setOnlineVoices] = useState(() => {
    try {
      return localStorage.getItem("waifu_online_voices") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (speaker.current) speaker.current.allowOnline = onlineVoices && !caps.privateMode;
  });

  /** Sends a message; if it calls her by name she reacts at once (ears up), before the answer arrives. */
  const say = (t: string, opts: { image?: ScreenImage; source?: "text" | "voice" } = {}) => {
    if (matchName(t, soul.names).addressed) setEmotion("surprised");
    soul.sendText(t, opts);
  };

  // Errors are shown as a toast that goes away by itself.
  // Parts of her 3D model (hair, clothes, weapons...) and the ones hidden for this character.
  const [modelParts, setModelParts] = useState<string[]>([]);
  const [savedHidden, setSavedHidden] = useState<string[] | null>(null);
  // Colours chosen for some of them, and each part's own colour.
  const [partColors, setPartColors] = useState<Record<string, string>>({});
  const [ownColors, setOwnColors] = useState<Record<string, string>>({});
  const colorSave = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    setModelParts([]);
    setSavedHidden(null);
    setPartColors({});
    getHiddenParts()
      .then((r) => {
        setSavedHidden(r.hidden);
        setPartColors(r.colors ?? {});
      })
      .catch(() => {});
  }, [soul.name]);
  const hiddenParts = useMemo(() => hiddenOrDefault(savedHidden, modelParts), [savedHidden, modelParts]);
  // Editar apariencia: touch-ups painted on her model, saved per character with the model version they fit.
  const [appearance, setAppearance] = useState<SavedAppearance>({ sig: null, edits: [] });
  const [modelSig, setModelSig] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [editTool, setEditTool] = useState<EditTool>({ tool: "piece", brush: 0.015, erase: false });
  const [selection, setSelection] = useState<Selection>(new Map());
  const [paint, setPaint] = useState<{ color: string; finish: Exclude<Finish, "original"> }>({ color: "#ffffff", finish: "normal" });
  const [editHistory, setEditHistory] = useState<AppearanceEdit[][]>([]);
  const appearanceSave = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    setAppearance({ sig: null, edits: [] });
    setModelSig(undefined);
    setSelection(new Map());
    setEditHistory([]);
    getAppearance()
      .then((a) => setAppearance({ sig: a.sig ?? null, edits: Array.isArray(a.edits) ? a.edits : [], mouth: a.mouth }))
      .catch(() => {});
  }, [soul.name]);
  // (touch-ups made on another version of the model would land on the wrong triangles: not applied)
  const appearanceStale = !!(appearance.sig && modelSig && appearance.edits.length && appearance.sig !== modelSig);
  const shownEdits = useMemo(() => (appearanceStale ? [] : appearance.edits), [appearance, appearanceStale]);
  const changeEdits = (edits: AppearanceEdit[]) => {
    setEditHistory((h) => [...h.slice(-49), appearance.edits]);
    saveLook({ sig: modelSig ?? appearance.sig, edits, mouth: appearance.mouth });
  };
  const saveLook = (next: SavedAppearance) => {
    setAppearance(next);
    clearTimeout(appearanceSave.current);
    appearanceSave.current = setTimeout(() => void saveAppearance(next).catch(() => setMicError("No se pudieron guardar los retoques del modelo.")), 500);
  };
  // The mouth drawn on models with no mouth of their own: whether she has one, and where it is.
  const [drawnMouth, setDrawnMouth] = useState<{ needs: boolean; place?: MouthPlace; metre?: number }>({ needs: false });
  const changeMouth = (mouth: SavedAppearance["mouth"]) => saveLook({ ...appearance, mouth });
  const editSelection = (finish: Finish) => {
    const add: AppearanceEdit[] = [...selection].filter(([, t]) => t.size).map(([mesh, t]) => ({ mesh, tris: toRanges(t), color: finish === "original" ? "#000000" : paint.color, finish }));
    if (!add.length) return;
    changeEdits([...shownEdits, ...add]);
    setSelection(new Map());
  };

  // Another character: her dialog box starts empty.
  useEffect(() => {
    updateDialog(() => ({ turn: -1, lines: [] }));
  }, [soul.name]);
  const spokenLang = chosenSpokenLang ?? soul.voice.speechLang ?? soul.voice.lang;
  spokenLangRef.current = spokenLang;
  // Sentences that are not being played (muted, no voice, an error) still appear after a moment.
  useEffect(() => {
    const t = setInterval(() => {
      updateDialog((d) => revealStale(d, Date.now(), !busy()));
    }, 400);
    return () => clearInterval(t);
  }, []);
  const lastLine = soul.lines.at(-1);
  const thinking = lastLine?.who === "user";
  const lastUser = [...soul.lines].reverse().find((l) => l.who === "user")?.text;
  const errorText = micError ?? soul.error;
  useEffect(() => {
    if (!micError) return;
    const t = setTimeout(() => setMicError(undefined), 7000);
    return () => clearTimeout(t);
  }, [micError]);

  useEffect(() => {
    speaker.current ??= new Speaker(voice, setSpeaking);
    speaker.current.setVoice(voice);
  }, [voice]);

  useEffect(() => {
    if (speaking) return;
    const t = setTimeout(() => setEmotion("neutral"), 2500);
    return () => clearTimeout(t);
  }, [speaking]);

  const getLevel = useCallback(() => (player.current?.playing ? player.current.level() : -1), []);

  // Raise the VAD threshold while she talks so her own voice (echo leftovers) does not trigger us.
  useEffect(() => {
    if (!listening || !caps.stt) return;
    const id = setInterval(() => {
      const ep = mic.current?.endpointer;
      if (!ep) return;
      const recent = performance.now() - (player.current?.lastEnded ?? 0) < ECHO_WINDOW_MS;
      ep.boost = busy() || recent ? (headphonesRef.current ? 1.5 : 3) : 1;
    }, 50);
    return () => clearInterval(id);
  }, [listening, caps.stt]);

  const startServerMic = async () => {
    mic.current = await startMic((ev) => {
      if (ev.type === "speech_start") {
        setStatus("Te escucho...");
        if (busy()) {
          stopSpeech(); // barge-in
          soul.interrupt();
        }
      } else if (ev.type === "discarded") {
        setStatus("");
      } else if (ev.type === "utterance") {
        setStatus("Transcribiendo...");
        const wav = encodeWav(resample(ev.samples, ev.sampleRate, 16000), 16000);
        transcribe(wav)
          .then((t) => {
            setStatus("");
            if (!t) return;
            const recent = performance.now() - (player.current?.lastEnded ?? 0) < ECHO_WINDOW_MS;
            if ((ev.startedDuringBoost || recent) && looksLikeEcho(t, spoken.current)) return; // it was her own voice
            stopSpeech();
            say(t, { source: "voice" });
          })
          .catch((e) => {
            setStatus("");
            setMicError(`No pude transcribir: ${e instanceof Error ? e.message : e}`);
          });
      }
    });
  };

  const startBrowserStt = () => {
    listener.current = new Listener(voice.lang, {
      onInterim: () => {
        if (busy() && headphonesRef.current) {
          stopSpeech();
          soul.interrupt();
        }
      },
      onFinal: (t) => {
        if (busy() && !headphonesRef.current) return;
        stopSpeech();
        say(t, { source: "voice" });
      },
      onError: (m) => {
        setMicError(m);
        setListening(false);
      },
    });
    listener.current.start();
  };

  const toggleMicRef = useRef<() => void>(() => {});
  // Desktop shell: global push-to-talk shortcut (Ctrl+Shift+Space) dispatches this event.
  useEffect(() => {
    const h = () => toggleMicRef.current();
    window.addEventListener("waifu:toggle-mic", h);
    return () => window.removeEventListener("waifu:toggle-mic", h);
  }, []);
  // Desktop shell: global shortcut (Ctrl+Shift+X) to take the screen back from her, from any program.
  const revokeRef = useRef<() => void>(() => {});
  revokeRef.current = soul.revokeControl;
  useEffect(() => {
    const h = () => revokeRef.current();
    window.addEventListener("waifu:revoke-control", h);
    return () => window.removeEventListener("waifu:revoke-control", h);
  }, []);

  const toggleMic = async () => {
    if (listening) {
      mic.current?.stop();
      mic.current = undefined;
      listener.current?.stop();
      setListening(false);
      setStatus("");
      return;
    }
    if (!caps.stt && !browserSttAllowed)
      return setMicError(caps.privateMode ? "Modo privado: el reconocimiento de voz del navegador envia el audio fuera; configura STT_PROVIDER=voicestudio." : "Este navegador no tiene reconocimiento de voz: configura STT_PROVIDER en el servidor.");
    setMicError(undefined);
    void getPlayer().unlock();
    try {
      if (caps.stt) await startServerMic();
      else startBrowserStt();
      setListening(true);
    } catch (e) {
      setMicError(`No pude abrir el microfono: ${e instanceof Error ? e.message : e}`);
    }
  };

  toggleMicRef.current = () => void toggleMic();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    void getPlayer().unlock();
    stopSpeech();
    say(t);
    setText("");
  };

  const stopSharing = () => {
    screen.current?.stop();
    setSharing(false);
    setWatching(false);
  };
  const toggleShare = async () => {
    if (sharing) return stopSharing();
    try {
      screen.current ??= new ScreenShare();
      await screen.current.start(() => {
        setSharing(false);
        setWatching(false);
      });
      setSharing(true);
    } catch (e) {
      // NotAllowedError = the user cancelled the picker: not an error worth showing.
      if (!(e instanceof DOMException && e.name === "NotAllowedError")) setMicError(`No pude compartir la pantalla: ${e instanceof Error ? e.message : e}`);
    }
  };
  const askAboutScreen = () => {
    const img = screen.current?.capture();
    if (!img) return setMicError("Primero pulsa 'Compartir pantalla'.");
    void getPlayer().unlock();
    stopSpeech();
    say(text.trim() || "Mira mi pantalla. ¿Que ves y como podria mejorarlo?", { image: img });
    setText("");
  };

  // Continuous observation: look for changes every few seconds; the server rate-limits what she actually says.
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => {
      const s = screen.current;
      if (!s?.active || busy() || !s.changed()) return;
      const img = s.capture(1024, 0.6);
      if (img) soul.sendWatch(img);
    }, 5000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watching]);

  // Camera gestures: only while the user has switched the camera on; analysed on this device.
  const onGesture = (g: Gesture) => {
    setLastGesture(g);
    setTimeout(() => setLastGesture((cur) => (cur === g ? undefined : cur)), 1800);
    if (g === "open_palm") {
      // "Stop" sign: she stops talking (no spoken answer).
      stopSpeech();
      soul.interrupt();
      return;
    }
    const mood: Partial<Record<Gesture, Emotion>> = { wave: "happy", thumbs_up: "happy", thumbs_down: "sad", victory: "happy", love: "shy", fist: "surprised", pointing_up: "thinking" };
    if (mood[g]) setEmotion(mood[g]!);
    if (g === "wave") window.dispatchEvent(new CustomEvent("waifu:avatar-wave"));
    soul.sendGesture(g);
  };
  const toggleCamera = async () => {
    if (cameraOn) {
      camera.current?.stop();
      setCameraOn(false);
      return;
    }
    try {
      camera.current ??= new GestureCamera();
      await camera.current.start(onGestureRef.current, () => setCameraOn(false));
      setCameraOn(true);
    } catch (e) {
      camera.current?.stop();
      if (!(e instanceof DOMException && e.name === "NotAllowedError")) setMicError(`No pude usar la camara: ${e instanceof Error ? e.message : e}`);
      else setMicError("Permiso de camara denegado.");
    }
  };
  const onGestureRef = useRef(onGesture);
  onGestureRef.current = onGesture;
  useEffect(() => {
    // show the live preview inside the bubble while the camera is on
    const box = previewRef.current;
    const video = camera.current?.preview;
    if (cameraOn && box && video && video.parentElement !== box) box.prepend(video);
  }, [cameraOn]);
  // Never leave the camera on when the app goes away.
  useEffect(() => () => camera.current?.stop(), []);

  const canListen = caps.stt || browserSttAllowed;
  const short = soul.names?.aliases.at(-1) ?? soul.name;
  const mood = !soul.connected
    ? "Sin conexion"
    : soul.toolStatus ?? (status || (speaking ? "Hablando..." : listening ? "Te escucho..." : "En linea"));

  return (
    <div className="app">
      <AvatarStage key={soul.name} character={soul.name} motion={soul.motion} look={soul.look} outline={outline} animeShading={animeShading} hiddenParts={hiddenParts} onParts={setModelParts} partColors={partColors} onPartColors={setOwnColors} appearance={shownEdits} mouth={appearance.mouth} onMouthPlaced={changeMouth} onDrawnMouth={(needs, place, metre) => setDrawnMouth({ needs, place, metre })} onModelSig={setModelSig} edit={editing ? editTool : null} selection={selection} onSelection={setSelection} onPick={(c) => {
          setPaint((p) => ({ color: c.color, finish: c.finish && c.finish !== "original" ? c.finish : p.finish }));
          setEditTool((t) => ({ ...t, tool: "piece" }));
        }} emotion={emotion} speaking={speaking} listening={listening} getLevel={getLevel} onTouch={(r) => soul.sendTouch(r)} />
      <div className="veil veil-top" aria-hidden="true" />
      <div className="veil veil-bottom" aria-hidden="true" />
      {editing && (
        <AppearanceEditor
          tool={editTool}
          onTool={setEditTool}
          mouth={drawnMouth.needs ? { place: drawnMouth.place, metre: drawnMouth.metre, off: appearance.mouth === "off", byHand: !!appearance.mouth && appearance.mouth !== "off" } : undefined}
          onMouth={changeMouth}
          selection={selection}
          onClear={() => setSelection(new Map())}
          color={paint.color}
          onColor={(color) => setPaint((p) => ({ ...p, color }))}
          finish={paint.finish}
          onFinish={(finish) => setPaint((p) => ({ ...p, finish }))}
          onApply={() => editSelection(paint.finish)}
          onRestore={() => editSelection("original")}
          canUndo={editHistory.length > 0}
          onUndo={() => {
            const prev = editHistory.at(-1);
            if (!prev) return;
            setEditHistory((h) => h.slice(0, -1));
            const next = { sig: modelSig ?? appearance.sig, edits: prev, mouth: appearance.mouth };
            setAppearance(next);
            void saveAppearance(next).catch(() => {});
          }}
          edits={shownEdits.length}
          onReset={() => {
            if (confirm(`¿Quitar todos los retoques de ${soul.name}? Puedes deshacerlo con "Deshacer" mientras el editor siga abierto.`)) changeEdits([]);
          }}
          stale={appearanceStale}
          onDiscardStale={() => {
            if (confirm("¿Borrar los retoques guardados que no encajan con este modelo?")) changeEdits([]);
          }}
          onClose={() => {
            setEditing(false);
            setSelection(new Map());
          }}
        />
      )}

      <header className="topbar">
        <div className="title">
          <span className="crest" aria-hidden="true">
            <RoseIcon size={18} />
          </span>
          <div>
            <h1>{soul.name}</h1>
            <p className="mood">
              <span className={soul.connected ? "dot on" : "dot"} aria-hidden="true" /> {mood}
            </p>
          </div>
        </div>
        <div className="top-actions">
          <button type="button" className="chip" aria-label="Capturar" title="Guardar una foto de ella" onClick={() => window.dispatchEvent(new CustomEvent("waifu:capture", { detail: { name: soul.name } }))}>
            <CameraIcon size={18} /> <span>Capturar</span>
          </button>
          <button type="button" className="round small" aria-label="Historial" title="Ver la conversacion" onClick={() => setHistoryOpen(true)}>
            <HistoryIcon size={18} />
          </button>
          <button type="button" className="round small" aria-label="Ajustes" title="Ajustes" onClick={() => setSettingsOpen(true)}>
            <GearIcon size={20} />
          </button>
        </div>
      </header>

      {cameraOn && (
        <div className="cam-bubble" ref={previewRef} role="status" aria-label="Camara activa">
          <span className="cam-badge">
            <span className="rec" aria-hidden="true" /> Camara
          </span>
          {lastGesture && <span className="cam-gesture" aria-live="polite">{GESTURE_EMOJI[lastGesture]}</span>}
          <button type="button" className="cam-close" aria-label="Apagar camara" onClick={() => void toggleCamera()}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {sharing && (
        <div className="sharing" role="status">
          <span className="rec" aria-hidden="true" /> {watching ? "Observando tu pantalla" : "Pantalla compartida"}
          <label className="switch" title="Ella comentara de vez en cuando si ve algo util (como mucho una vez cada ~25 s, solo si la pantalla cambio).">
            <input type="checkbox" checked={watching} onChange={(e) => setWatching(e.target.checked)} /> Observacion continua
          </label>
        </div>
      )}

      <div className={`bottom${soul.approvals.length ? " asking" : ""}`}>
        <DialogBox name={soul.name} lines={dialog.lines} thinking={thinking} userText={lastUser} />

        {soul.control && (
          <div className="control-banner" role="status">
            <span>
              <strong>{short} tiene el control de tu pantalla</strong> hasta que termine lo que le pediste.
              <small> Borrar, cerrar o enviar sigue preguntandote. Atajo para quitarselo: Ctrl + Mayus + X.</small>
            </span>
            <button type="button" onClick={soul.revokeControl}>
              Quitar el control
            </button>
          </div>
        )}
        {soul.approvals.map((r) => (
          <ApprovalCard key={r.id} req={r} name={short} onAnswer={(ok, give) => soul.answerApproval(r.id, ok, give)} />
        ))}

        <div className="dock">
          <div className="controls">
            {soul.caps.vision && ScreenShare.supported && (
              <button
                type="button"
                className={`round${sharing ? " on" : ""}`}
                aria-label={sharing ? "Dejar de compartir" : "Compartir pantalla"}
                title={sharing ? "Dejar de compartir la pantalla" : "Compartir una ventana (mejor que toda la pantalla)"}
                onClick={() => void toggleShare()}
              >
                <ScreenIcon />
              </button>
            )}
            {soul.caps.vision && ScreenShare.supported && (
              <button type="button" className="round" aria-label="Preguntar por mi pantalla" title="Preguntarle por lo que se ve en tu pantalla" onClick={askAboutScreen} disabled={!sharing}>
                <EyeIcon />
              </button>
            )}
            <button
              type="button"
              className={`mic${listening ? " on" : ""}`}
              aria-label={listening ? "Dejar de escuchar" : "Hablar"}
              aria-pressed={listening}
              title={canListen ? (listening ? "Dejar de escuchar" : `Hablar con ${short}`) : "Sin reconocimiento de voz aqui: escribele o configura STT_PROVIDER"}
              onClick={() => void toggleMic()}
              disabled={!canListen}
            >
              <MicIcon size={30} />
            </button>
            <button
              type="button"
              className={`round${cameraOn ? " on" : ""}`}
              aria-label={cameraOn ? "Apagar camara" : "Encender camara (gestos)"}
              aria-pressed={cameraOn}
              title={cameraOn ? "Apagar la camara" : "Encender la camara para que reconozca tus gestos (todo se analiza en tu equipo)"}
              onClick={() => void toggleCamera()}
            >
              <VideoIcon />
            </button>
            <button type="button" className="round" aria-label="Callar" title="Que deje de hablar" onClick={() => { stopSpeech(); soul.interrupt(); }}>
              <StopIcon />
            </button>
          </div>
          <form className="composer" onSubmit={submit}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Escribele a ${short}...`} aria-label={`Mensaje para ${soul.name}`} />
            <button type="submit" className="send" aria-label="Enviar" disabled={!text.trim()}>
              <SendIcon size={18} /> <span>Enviar</span>
            </button>
          </form>
        </div>
      </div>

      {errorText ? (
        <p className="toast" role="alert">
          {errorText}
        </p>
      ) : (
        (soul.notice ?? voiceHint) && (
          <p className="toast info" role="status" onClick={() => setVoiceHint(undefined)}>
            {soul.notice ?? voiceHint}
          </p>
        )
      )}

      {historyOpen && (
        <div className="sheet-backdrop" onClick={() => setHistoryOpen(false)}>
          <section className="sheet history" role="dialog" aria-modal="true" aria-label="Conversacion" onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>Conversacion</h2>
              <button type="button" className="round small" aria-label="Cerrar conversacion" onClick={() => setHistoryOpen(false)}>
                <CloseIcon size={18} />
              </button>
            </header>
            <div className="log">
              {soul.lines.length === 0 && <p className="empty">Todavia no habeis hablado.</p>}
              {soul.lines.map((l) => (
                <p key={l.id} className={`bubble ${l.who}`}>
                  {l.who === "soul" && <b>{soul.name}</b>}
                  <span>{l.text}</span>
                </p>
              ))}
            </div>
          </section>
        </div>
      )}

      {settingsOpen && (
        <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <section className="sheet" role="dialog" aria-modal="true" aria-label="Ajustes" onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>Ajustes</h2>
              <button type="button" className="round small" aria-label="Cerrar ajustes" onClick={() => setSettingsOpen(false)}>
                <CloseIcon size={18} />
              </button>
            </header>
            <CharacterPicker current={soul.name} />
            <GrowthPanel character={soul.name} />
            <PartsPanel
              name={soul.name}
              parts={modelParts}
              hidden={hiddenParts}
              onChange={(h) => {
                setSavedHidden(h);
                void saveHiddenParts(h).catch(() => {});
              }}
              colors={partColors}
              ownColors={ownColors}
              onColors={(c) => {
                setPartColors(c);
                // (saved once the picker is still for a moment)
                clearTimeout(colorSave.current);
                colorSave.current = setTimeout(() => void savePartColors(c).catch(() => {}), 600);
              }}
            />
            <div className="row">
              <span>
                Editar apariencia
                <small>Elige piezas del modelo (o pinta una zona con el pincel) y cambia su color y su material: metal brillante, tela, cuero, mate. Incluye cuentagotas. Se guarda para este personaje.</small>
              </span>
              <button
                type="button"
                className="btn"
                disabled={!modelSig}
                onClick={() => {
                  setSettingsOpen(false);
                  setEditing(true);
                }}
              >
                Editar
              </button>
            </div>
            <label className="row">
              <span>
                Contorno de dibujo
                <small>Lineas finas alrededor del personaje, como en un anime (cel shading).</small>
              </span>
              <input
                type="checkbox"
                checked={outline}
                onChange={(e) => {
                  setOutline(e.target.checked);
                  try {
                    localStorage.setItem("waifu_outline", e.target.checked ? "1" : "0");
                  } catch {
                    /* private window: only for this session */
                  }
                }}
              />
            </label>
            <label className="row">
              <span>
                Sombreado anime
                <small>Luz y sombra en dos tonos marcados, con un borde de luz suave. Para todos los personajes.</small>
              </span>
              <input
                type="checkbox"
                checked={animeShading}
                onChange={(e) => {
                  setAnimeShading(e.target.checked);
                  try {
                    localStorage.setItem("waifu_anime_shading", e.target.checked ? "1" : "0");
                  } catch {
                    /* private window: only for this session */
                  }
                }}
              />
            </label>
            <label className="row">
              <span>
                Uso auriculares
                <small>Permite interrumpirla hablando con mas sensibilidad.</small>
              </span>
              <input type="checkbox" checked={headphones} onChange={(e) => setHeadphones(e.target.checked)} />
            </label>
            <label className="row file">
              <span>
                Cambiar modelo 3D
                <small>Elige un archivo .vrm para {soul.name}: se guarda y se usara cada vez que abras la app.</small>
              </span>
              <span className="btn">Elegir .vrm</span>
              <input type="file" accept=".vrm,.glb" hidden onChange={(e) => e.target.files?.[0] && window.dispatchEvent(new CustomEvent("waifu:load-model", { detail: e.target.files[0] }))} />
            </label>
            <label className="row">
              <span>
                Hablar en japones
                <small>Dice sus frases en japones, como en el anime; en pantalla ves lo que dice en espanol. Tu le sigues hablando en espanol.</small>
              </span>
              <input
                type="checkbox"
                checked={spokenLang.startsWith("ja")}
                onChange={(e) => {
                  const lang = e.target.checked ? "ja-JP" : soul.voice.lang;
                  setSpokenLang(lang);
                  soul.setSpeechLang(lang);
                  voiceWarned.current = false;
                }}
              />
            </label>
            <label className="row file">
              <span>
                Voz de {soul.name}
                <small>{voiceStatus ?? "Muestra .wav de su voz (5-15 s, solo voz, sin musica). Se guarda y crea su voz en VoiceStudio; no hace falta volver a cargarla."}</small>
              </span>
              <span className="btn">Elegir .wav</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setVoiceStatus("Guardando la voz...");
                  const r = await savePersonal("voice", await f.arrayBuffer());
                  setVoiceStatus(r.ok ? `Guardada. ${r.message}` : `No se guardo: ${r.message}`);
                }}
              />
            </label>
            {!caps.privateMode && (
              <label className="row">
                <span>
                  Voces en linea del navegador
                  <small>Suenan mas naturales, pero cada frase se envia a Microsoft o Google. Solo se usan si VoiceStudio no esta disponible. Desactivado = solo voces instaladas en tu equipo.</small>
                </span>
                <input
                  type="checkbox"
                  checked={onlineVoices}
                  onChange={(e) => {
                    setOnlineVoices(e.target.checked);
                    try {
                      localStorage.setItem("waifu_online_voices", e.target.checked ? "1" : "0");
                    } catch {
                      /* private window: only for this session */
                    }
                  }}
                />
              </label>
            )}
            <div className="row info">
              <span>
                Voz
                <small>
                  Oido: {caps.stt ? "en tu equipo" : browserSttAllowed ? "navegador (tu audio se envia a Google/Microsoft)" : "no disponible (escribe)"} · Habla: {caps.tts ? "en tu equipo" : "voz del navegador"}
                  {caps.privateMode && " · Modo privado: nada sale de este equipo"}
                </small>
              </span>
            </div>
            <div className="row info">
              <span>
                Gestos con la camara
                <small>👋 saludar · 👍 bien · 👎 mal · ✌️ victoria · 🤟 te quiero · ✋ (quieta) que se calle · ☝️ pensar. Solo con la camara encendida; las imagenes no salen de tu equipo.</small>
              </span>
            </div>
            <div className="row info">
              <span>
                Atajo en la app de escritorio
                <small>Ctrl + Mayus + Espacio activa o desactiva el microfono desde cualquier programa.</small>
              </span>
            </div>
            <div className="row info">
              <span>
                Version
                <small>{typeof __APP_BUILD__ === "string" ? __APP_BUILD__ : "desarrollo"}</small>
              </span>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
