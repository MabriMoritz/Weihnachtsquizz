/**
 * Beamer-Quiz – Live-Voting-App
 * Ein Server, kein Build-Schritt, Zustand komplett im RAM.
 */
const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");

const questions = require("./questions.json");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "quiz2026";
const PORT = process.env.PORT || 3000;

// ---------- Fragen beim Start validieren ----------
function validateQuestions(qs) {
  if (!Array.isArray(qs) || qs.length === 0) {
    throw new Error("questions.json muss ein nicht-leeres Array sein.");
  }
  qs.forEach((q, i) => {
    const where = `questions.json, Frage ${i + 1}`;
    if (typeof q.question !== "string" || !q.question.trim()) {
      throw new Error(`${where}: "question" fehlt oder ist leer.`);
    }
    if (q.type === "choice") {
      if (!Array.isArray(q.answers) || q.answers.length < 2 || q.answers.length > 4) {
        throw new Error(`${where}: "answers" braucht 2–4 Einträge.`);
      }
      if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.answers.length) {
        throw new Error(`${where}: "correct" muss ein gültiger Antwort-Index sein.`);
      }
    } else if (q.type === "estimate") {
      if (!Number.isFinite(q.correct)) {
        throw new Error(`${where}: "correct" muss eine Zahl sein.`);
      }
    } else {
      throw new Error(`${where}: unbekannter "type" (${q.type}).`);
    }
  });
}
validateQuestions(questions);

// ---------- Express ----------
const app = express();
app.use(express.static(path.join(__dirname, "public")));
app.get("/beamer", (_req, res) => res.sendFile(path.join(__dirname, "public", "beamer.html")));
app.get("/admin", (_req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));

const server = http.createServer(app);
const io = new Server(server);

// ---------- Spielzustand (RAM) ----------
function initialState() {
  return {
    phase: "lobby", // lobby | question | reveal | leaderboard | podium
    currentQuestionIndex: -1,
    questionStartedAt: null,
    votes: {},        // playerId -> answer (Index bei choice, Zahl bei estimate)
    players: {},      // playerId -> { name, score, connected }
    lastResults: {},  // playerId -> Ergebnis der zuletzt aufgelösten Frage
    reveal: null,     // Auflösungs-Daten der aktuellen Frage
    recentJoins: [],  // zuletzt beigetretene Namen (für Lobby-Chips)
  };
}
let state = initialState();

// ---------- Helfer ----------
function currentQuestion() {
  return state.currentQuestionIndex >= 0 ? questions[state.currentQuestionIndex] : null;
}

// Frage OHNE "correct" – geht an Gäste und Beamer.
function publicQuestion() {
  const q = currentQuestion();
  if (!q) return null;
  const pub = { type: q.type, question: q.question };
  if (q.type === "choice") pub.answers = q.answers;
  if (q.type === "estimate") pub.unit = q.unit || "";
  return pub;
}

// Rangliste mit Standard-Wettkampf-Ranking (gleiche Punkte = gleicher Rang).
function fullLeaderboard() {
  const sorted = Object.entries(state.players)
    .map(([pid, p]) => ({ pid, name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score);
  let lastScore = null;
  let lastRank = 0;
  sorted.forEach((e, i) => {
    if (e.score === lastScore) {
      e.rank = lastRank;
    } else {
      e.rank = i + 1;
      lastRank = i + 1;
      lastScore = e.score;
    }
  });
  return sorted;
}

function buildPublicState() {
  const showQuestion = state.phase === "question" || state.phase === "reveal";
  const showLeaderboard = state.phase === "leaderboard" || state.phase === "podium";
  return {
    phase: state.phase,
    questionIndex: state.currentQuestionIndex,
    totalQuestions: questions.length,
    question: showQuestion ? publicQuestion() : null,
    votesCount: Object.keys(state.votes).length,
    playersCount: Object.keys(state.players).length,
    connectedCount: Object.values(state.players).filter((p) => p.connected).length,
    recentJoins: state.recentJoins.slice(-20),
    questionStartedAt: state.questionStartedAt,
    serverNow: Date.now(),
    reveal: state.phase === "reveal" ? state.reveal : null,
    leaderboard: showLeaderboard
      ? fullLeaderboard().slice(0, 10).map(({ name, score, rank }) => ({ name, score, rank }))
      : null,
  };
}

// Admin bekommt zusätzlich die volle Frage INKLUSIVE richtiger Antwort –
// aber nur im "admin"-Raum (nach Passwort-Prüfung).
function buildAdminState() {
  const pub = buildPublicState();
  return {
    ...pub,
    currentQuestionFull: currentQuestion(),
    upcomingQuestionFull: questions[state.currentQuestionIndex + 1] || null,
    isLastQuestion: state.currentQuestionIndex === questions.length - 1,
    hasQuestions: questions.length > 0,
  };
}

// Personalisierte Daten eines Spielers (eigener Punktestand, Vote, Ergebnis).
// rankByPid kann für den Rundum-Broadcast einmal vorberechnet mitgegeben werden.
function buildMe(pid, rankByPid) {
  const p = state.players[pid];
  if (!p) return null;
  if (!rankByPid) {
    rankByPid = {};
    fullLeaderboard().forEach((e) => (rankByPid[e.pid] = e.rank));
  }
  return {
    name: p.name,
    score: p.score,
    rank: rankByPid[pid] || null,
    hasVoted: pid in state.votes,
    vote: pid in state.votes ? state.votes[pid] : null,
    lastResult: state.lastResults[pid] || null,
  };
}

// Öffentliche Sicht (Beamer/Gäste) + Admin. Ohne die teure Pro-Spieler-Schleife.
function emitPublic() {
  io.emit("state-update", buildPublicState());
  io.to("admin").emit("admin-state", buildAdminState());
}

// Voller Broadcast inkl. me-update an JEDEN Spieler.
// Nur bei Phasenwechseln nötig (Join, Reveal, Leaderboard, Reset), NICHT pro Vote.
function broadcast() {
  emitPublic();
  const rankByPid = {};
  fullLeaderboard().forEach((e) => (rankByPid[e.pid] = e.rank));
  for (const pid of Object.keys(state.players)) {
    io.to("p:" + pid).emit("me-update", buildMe(pid, rankByPid));
  }
}

// Gedrosseltes Fortschritts-Update (nur Vote-Zähler für Beamer/Admin).
// Verhindert, dass 100 gleichzeitige Votes 100 volle Broadcasts auslösen.
let progressTimer = null;
let progressPending = false;
function scheduleProgressBroadcast() {
  if (progressTimer) { progressPending = true; return; }
  emitPublic();
  progressTimer = setTimeout(() => {
    progressTimer = null;
    if (progressPending) { progressPending = false; scheduleProgressBroadcast(); }
  }, 200);
}

function startQuestion(index) {
  state.currentQuestionIndex = index;
  state.phase = "question";
  state.votes = {};
  state.lastResults = {};
  state.reveal = null;
  state.questionStartedAt = Date.now();
  broadcast();
}

// ---------- Scoring ----------
function scoreQuestion() {
  const q = currentQuestion();
  state.lastResults = {};

  if (q.type === "choice") {
    const counts = q.answers.map(() => 0);
    for (const [pid, ans] of Object.entries(state.votes)) {
      counts[ans]++;
      const correct = ans === q.correct;
      const points = correct ? 100 : 0;
      state.players[pid].score += points;
      state.lastResults[pid] = { type: "choice", points, correct, answer: ans };
    }
    state.reveal = {
      type: "choice",
      correct: q.correct,
      counts,
      total: Object.keys(state.votes).length,
    };
  } else {
    // estimate: rangbasiert – bester Tipp 100, linear runter bis 10, Gleichstand = gleiche Punkte
    const voters = Object.entries(state.votes).map(([pid, value]) => ({
      pid,
      value,
      deviation: Math.abs(value - q.correct),
    }));
    voters.sort((a, b) => a.deviation - b.deviation);
    const n = voters.length;
    let prevDeviation = null;
    let prevPoints = 0;
    voters.forEach((v, i) => {
      let points;
      if (prevDeviation !== null && v.deviation === prevDeviation) {
        points = prevPoints; // Gleichstand
      } else {
        points = Math.round(100 - i * (90 / Math.max(1, n - 1)));
      }
      prevDeviation = v.deviation;
      prevPoints = points;
      v.points = points;
      state.players[v.pid].score += points;
      state.lastResults[v.pid] = {
        type: "estimate",
        points,
        deviation: v.deviation,
        answer: v.value,
      };
    });
    state.reveal = {
      type: "estimate",
      correct: q.correct,
      unit: q.unit || "",
      guesses: voters.map((v) => ({
        name: state.players[v.pid].name,
        value: v.value,
        deviation: v.deviation,
        points: v.points,
      })),
    };
  }

  // Wer nicht abgestimmt hat: 0 Punkte
  for (const pid of Object.keys(state.players)) {
    if (!(pid in state.votes)) {
      state.lastResults[pid] = { type: q.type, points: 0, noVote: true };
    }
  }
}

// ---------- Socket.io ----------
io.on("connection", (socket) => {
  // Aktuellen Zustand sofort schicken (z.B. für Beamer, der einfach nur zuschaut)
  socket.emit("state-update", buildPublicState());

  socket.on("join", (payload, ack) => {
    payload = payload || {};
    const playerId = typeof payload.playerId === "string" ? payload.playerId.slice(0, 64) : "";
    if (!playerId) {
      if (typeof ack === "function") ack({ error: "invalid" });
      return;
    }
    let player = state.players[playerId];
    if (!player) {
      const name = typeof payload.name === "string" ? payload.name.trim().slice(0, 20) : "";
      if (!name) {
        if (typeof ack === "function") ack({ error: "name-required" });
        return;
      }
      player = state.players[playerId] = { name, score: 0, connected: true };
      state.recentJoins.push(name);
      if (state.recentJoins.length > 20) state.recentJoins.shift();
    }
    player.connected = true;
    socket.data.playerId = playerId;
    socket.join("p:" + playerId);
    if (typeof ack === "function") ack({ ok: true, name: player.name });
    broadcast();
  });

  socket.on("vote", (payload) => {
    payload = payload || {};
    const pid = socket.data.playerId;
    if (!pid || !state.players[pid]) return;           // nur nach join
    if (payload.playerId && payload.playerId !== pid) return;
    if (state.phase !== "question") return;            // nur bei offener Frage
    if (pid in state.votes) return;                    // ein Vote pro Frage, Rest still ignorieren
    const q = currentQuestion();
    if (!q) return;

    let answer = payload.answer;
    if (q.type === "choice") {
      if (!Number.isInteger(answer) || answer < 0 || answer >= q.answers.length) return;
    } else {
      answer = Number(answer);
      if (!Number.isFinite(answer)) return;
    }
    state.votes[pid] = answer;
    // Nur den Voter selbst aktualisieren (sein hasVoted/vote) – nicht alle Spieler.
    // Der Vote-Zähler für Beamer/Admin läuft gedrosselt.
    io.to("p:" + pid).emit("me-update", buildMe(pid));
    scheduleProgressBroadcast();
  });

  // Admin-Events: Passwort wird bei jedem Event mitgeschickt und geprüft.
  const adminOn = (event, handler) => {
    socket.on(event, (payload) => {
      payload = payload || {};
      if (String(payload.password || "") !== ADMIN_PASSWORD) {
        socket.emit("admin-error", "Falsches Passwort");
        return;
      }
      handler(payload);
    });
  };

  adminOn("admin:join", () => {
    socket.join("admin");
    socket.emit("admin-ok");
    socket.emit("admin-state", buildAdminState());
  });

  adminOn("admin:start-question", () => {
    if (state.phase === "lobby" && questions.length > 0) startQuestion(0);
  });

  adminOn("admin:close-question", () => {
    if (state.phase !== "question") return;
    scoreQuestion();
    state.phase = "reveal";
    broadcast();
  });

  adminOn("admin:show-leaderboard", () => {
    if (state.phase !== "reveal") return;
    state.phase = "leaderboard";
    broadcast();
  });

  adminOn("admin:next-question", () => {
    if (state.phase !== "leaderboard") return;
    if (state.currentQuestionIndex + 1 >= questions.length) return; // nach letzter Frage deaktiviert
    startQuestion(state.currentQuestionIndex + 1);
  });

  adminOn("admin:show-podium", () => {
    const lastDone = state.currentQuestionIndex === questions.length - 1;
    if (!lastDone) return;
    if (state.phase !== "leaderboard" && state.phase !== "reveal") return;
    state.phase = "podium";
    broadcast();
  });

  adminOn("admin:reset", () => {
    state = initialState();
    io.emit("force-rejoin"); // Gäste melden sich mit gespeicherter UUID/Name neu an
    broadcast();
  });

  socket.on("disconnect", () => {
    const pid = socket.data.playerId;
    if (!pid || !state.players[pid]) return;
    // Nur als getrennt markieren, wenn kein anderer Tab/Socket dieses Spielers mehr offen ist
    const room = io.sockets.adapter.rooms.get("p:" + pid);
    if (!room || room.size === 0) {
      state.players[pid].connected = false;
      broadcast();
    }
  });
});

server.listen(PORT, () => {
  console.log(`Beamer-Quiz läuft auf Port ${PORT}`);
  console.log(`  Gäste:  http://localhost:${PORT}/`);
  console.log(`  Beamer: http://localhost:${PORT}/beamer`);
  console.log(`  Admin:  http://localhost:${PORT}/admin`);
  console.log(`  ${questions.length} Fragen geladen.`);
  if (!process.env.ADMIN_PASSWORD) {
    console.log(`  Hinweis: ADMIN_PASSWORD nicht gesetzt – Default "quiz2026" aktiv.`);
  }
});
