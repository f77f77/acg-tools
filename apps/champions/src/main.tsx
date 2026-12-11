import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import { loadGeneratedSpeciesData } from "./lib/species";
import { loadMovesData } from "./lib/movesCache";
import { DATA_TIMEOUT_MS } from "./lib/staticData";

async function loadStartupRoster(): Promise<boolean> {
  const deadline = performance.now() + DATA_TIMEOUT_MS;
  let [rosterCount] = await Promise.all([loadGeneratedSpeciesData(), loadMovesData()]);
  const remaining = Math.floor(deadline - performance.now());
  // Keep a transient roster retry within the original startup timeout.
  if (!rosterCount && remaining > 0) {
    const retry = loadGeneratedSpeciesData(undefined, remaining);
    void loadMovesData();
    rosterCount = await retry;
  }
  return rosterCount > 0;
}

const startupRoster = loadStartupRoster();
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App startupRoster={startupRoster} />
  </React.StrictMode>,
);
