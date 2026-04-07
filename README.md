# 🛰️ ORBITA — Monitor de Satélites en Tiempo Real

Dashboard de monitoreo satelital con WebSocket, N2YO API y Open-Notify.

---

## 📦 Instalación

```bash
cd satellite-server
npm install
```

## 🔑 API Key

1. Registrate en https://www.n2yo.com/api/
2. Copiá tu API key

## 🚀 Arrancar el servidor

```bash
# Con tu API key:
N2YO_API_KEY=TU_KEY_AQUI node server.js

# O editá server.js línea 13 directamente:
# const N2YO_KEY = 'TU_KEY_AQUI';
```

## 🌐 Ver el dashboard

Abrí `dashboard.html` en tu navegador (doble click o `open dashboard.html`).

El dashboard conecta automáticamente a `ws://localhost:8080`.

---

## 🏗️ Arquitectura

```
dashboard.html  ←──WebSocket──→  server.js
                                    │
                        ┌───────────┼───────────┐
                        ↓           ↓           ↓
                   N2YO API    N2YO API    Open-Notify
                  /above...   /positions   ISS JSON
                 (cada 10s)   (cada 10s)  (cada 5s)
```

## 📊 KPIs en tiempo real

| KPI | Fuente | Frecuencia |
|-----|--------|------------|
| Satélites visibles | N2YO /above | 10s |
| Altitud ISS | N2YO /positions | 10s |
| Velocidad orbital | Calculada (vis-viva) | 10s |
| Posición ISS | Open-Notify | 5s |

## 📡 Eventos WebSocket

| Tipo | Descripción |
|------|-------------|
| `snapshot` | Estado completo al conectar |
| `iss_update` | Posición actualizada de la ISS |
| `visible_update` | Lista de satélites visibles + historial |
| `positions_update` | Posiciones de satélites rastreados |

## ⚠️ Free tier N2YO

- ~1000 requests/día
- Con los intervals configurados: ~10 requests cada 10s = ~8640/día
- **Recomendación para TP**: aumentar `VISIBLE_POLL_MS` a `30_000` y `POSITIONS_POLL_MS` a `30_000`

## 📍 Cambiar ubicación del observador

Editá en `server.js`:
```js
const OBSERVER = {
  lat: -34.6037,    // ← tu latitud
  lng: -58.3816,    // ← tu longitud
  alt: 25,
  name: 'Buenos Aires'
};
```
