# 🔥 BurnCap — HUD en vivo de tokens, cuotas y costo para Antigravity

[English](README.md) | [Русский](README.ru.md) | **Español**

**Deja de quemar tu cuota de Antigravity a ciegas.**  
BurnCap es un plugin **100% local y sin dependencias externas** para Google Antigravity. Muestra en tiempo real el costo de cada chat (`$` equivalente API), el ritmo de cuotas `5h / 7d`, el crecimiento de la ventana de contexto, una puntuación de eficiencia en vivo (`0–100`) y detiene fugas de tokens **antes** de que ocurran mediante **hooks de 0 tokens**.

---

## ¿Qué hace BurnCap?

- **Panel lateral HUD en vivo:** muestra el costo actual, porcentaje de cuota, tasa de caché de prompt y cuándo conviene ejecutar `/compact` o abrir un chat nuevo. Modo minimalista por defecto; tablas de modelos, gráficos y subagentes a un clic en modo Detallado.
- **Protecciones en tiempo de ejecución (0 tokens):** bloquea lecturas completas de archivos grandes (`>20 KB`), volcados/JSON minificados, SQL sin `LIMIT`, bucles de error (3–5 intentos fallidos seguidos) y avisa antes de cruzar el umbral de tarifa `2x`.
- **Comandos instantáneos en el chat (`0 tokens`):** escribe `/costo` o `/costo hoy` (también funcionan `/cost` y `/цена`) para ver al instante el desglose del chat, subagentes, ahorro por cambio de modelo y puntuación de eficiencia.
- **Ocultar archivos pesados a la IA:** escáner integrado que detecta lockfiles, bundles, volcados y SVGs pesados y los añade a las reglas de exclusión de IA sin tocar Git.
- **Interfaz en 3 idiomas:** cambia entre **Español**, **English** y **Русский** en cualquier momento desde Ajustes (`⚙`).

---

## Instalación en 30 segundos (Antigravity)

**Requisitos:** Node.js `>= 18` y Git.

### Windows (PowerShell)
```powershell
git clone https://github.com/rinatuspensky/burncap.git "$env:USERPROFILE\.gemini\config\plugins\chat-cost-hud"
```

### macOS / Linux
```bash
git clone https://github.com/rinatuspensky/burncap.git "$HOME/.gemini/config/plugins/chat-cost-hud"
```

### Activar en Antigravity
1. Reinicia Antigravity (o actualiza **Plugins / Customizations**).
2. Activa **BurnCap** en tu lista de plugins.
3. Abre el panel lateral **BurnCap** o escribe `/costo` en cualquier chat.

*(Consejo: pulsa `⚙` en el HUD para cambiar el idioma a **Español** y elegir modo Minimalista o Detallado.)*

### Actualizar más adelante
```bash
git -C "$HOME/.gemini/config/plugins/chat-cost-hud" pull
```
*(Tu archivo personal `settings.json` nunca se sobrescribe.)*

---

## Privacidad y seguridad

- **100% local:** el servidor del panel corre solo en `127.0.0.1` con CORS estricto local.
- **Cero telemetría:** tu código, prompts, transcripciones y rutas locales nunca salen de tu equipo.
- **Cero dependencias npm:** Node.js ESM puro, fácil de auditar.
- La única petición de red opcional es pulsar manualmente **"Actualizar precios"** en Ajustes para descargar tarifas públicas desde OpenRouter / LiteLLM.

---

## Feedback y reporte de errores

¿Algo falló al instalar (especialmente en macOS/Linux), encontraste un error o echas en falta alguna métrica?

- 🐛 **[Reportar un error](https://github.com/rinatuspensky/burncap/issues/new/choose)**
- 💡 **[Enviar ideas / feedback](https://github.com/rinatuspensky/burncap/discussions)**

También tienes los botones de Feedback al final de la pestaña de Ajustes (`⚙`) dentro de BurnCap.

---

## Licencia

[MIT](LICENSE)
