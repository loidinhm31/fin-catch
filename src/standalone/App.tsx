/**
 * Web Application Entry Point
 *
 * Uses the FinCatchApp component from ../embed for consistency.
 * This allows fin-catch to run standalone or be embedded in other apps.
 */
import { FinCatchApp } from "../embed";
import "../styles/global.css";

export default function App() {
  return <FinCatchApp />;
}
