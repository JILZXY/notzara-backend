export default function HomePage() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem", maxWidth: "40rem" }}>
      <h1>Notzara Backend</h1>
      <p>Base de infraestructura activa (Fase 1: Docker + repo).</p>
      <ul>
        <li>
          <a href="/healthz">/healthz</a>
        </li>
        <li>
          <a href="/readyz">/readyz</a>
        </li>
      </ul>
    </main>
  );
}
