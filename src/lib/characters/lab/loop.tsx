/**
 * Development page (characters-loop.html): this iPad's camera, read and
 * drawn as a character like a mirror, and "the other iPad" drawing the
 * same face from the messages, sent through a pretend call (a loopback).
 * The other iPad's tile shows the same camera unmirrored, standing in for
 * the call video, so the character can be placed over the face there too.
 * Tests check the messages and take pictures. Not part of the app.
 */
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { CharacterLayer } from "../CharacterLayer";
import { CharacterPicker } from "../CharacterPicker";
import { characterBus, isCharMsg, readCharMsg, type CharMsg, type CharacterId } from "../characterBus";

const sent: CharMsg[] = [];
/** Test switches: drop messages until this time (a call hiccup), and send
 *  without the head (an older app). */
let blockUntil = 0;
let noHead = false;
characterBus.setDailySender((m) => {
  const wire = JSON.parse(JSON.stringify(m)) as CharMsg;
  if (noHead) delete wire.h;
  sent.push(wire);
  if (sent.length > 400) sent.shift();
  if (performance.now() < blockUntil) return true;
  setTimeout(() => { if (isCharMsg(wire)) characterBus.receive(wire); }, 30);
  return true;
});

let setPick: (id: CharacterId | null) => void = () => {};

function Camera({ mirror }: { mirror: boolean }) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  useEffect(() => {
    void navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } }).then(setStream).catch(() => setStream(null));
  }, []);
  return <video className={mirror ? "mirror" : ""} autoPlay muted playsInline ref={el => { if (el && stream && el.srcObject !== stream) el.srcObject = stream; }} />;
}

function App() {
  const [pick, setP] = useState<CharacterId | null>(null);
  setPick = setP;
  return (
    <div>
      <div className="row">
        <div className="tile mirror" data-testid="me-tile"><span className="cap">Me (mirror)</span><Camera mirror /><CharacterLayer mode="local" character={pick} /></div>
        <div className="tile" data-testid="them-tile"><span className="cap">Other iPad</span><Camera mirror={false} /><CharacterLayer mode="remote" /></div>
      </div>
      <div style={{ padding: "0 12px", width: 860 }}><CharacterPicker value={pick} onChange={setP} /></div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
(window as unknown as { loop: unknown }).loop = {
  pick: (id: CharacterId | null) => setPick(id),
  block: (ms: number) => { blockUntil = performance.now() + ms; },
  noHead: (on: boolean) => { noHead = on; },
  sent: () => sent.slice(),
  last: () => sent[sent.length - 1] ?? null,
  read: (m: CharMsg) => {
    const r = readCharMsg(m);
    return { id: r.id, frame: r.frame ? { w: Array.from(r.frame.w), yaw: r.frame.yaw, pitch: r.frame.pitch, roll: r.frame.roll, seen: r.frame.seen } : null };
  },
};
document.title = "loop ready";
