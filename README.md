<p align="center"><img src="docs/logo.png" alt="Steeky" width="300"></p>

# Steeky

Creador de stickers para WhatsApp que funciona en el navegador. Sin cuenta y sin publicidad.

**Usalo acá:** https://klausstin.github.io/steeky/

<p align="center"><img src="docs/steeky-celu.png" alt="Steeky en el celu, en modo claro y oscuro" width="520"></p>

## Cómo se usa

![Cómo se hace un sticker con Steeky](docs/como-se-usa.png)

## Qué hace

- **Quitar el fondo es opcional.** Cuando elegís una foto, queda entera y vos decidís: quitarle el fondo con la IA, recortarla a mano (goma, varita) o con una forma, o dejarla así. La IA corre en tu celu o tu compu: las fotos no se suben a ningún lado. La primera vez baja el modelo (unos 40 MB) y después queda guardado.
- **Retoques:** goma, recuperar, varita para fondos lisos, zoom con dos dedos y formas (círculo, cuadrado, corazón).
- **Borde y sombra opcionales**: por defecto el sticker va sin borde; en la pestaña Borde le podés poner el borde troquelado (blanco o de color) y sombra. También **texto** con cinco letras, colores y contorno.
- **Mis stickers:** todo queda guardado en el navegador, ordenado en **carpetas** y con filtro por formato. Se puede importar (archivos sueltos o un `.zip`, que si tiene carpetas las arma igual) y descargar varios juntos.

## Los tres formatos

| Formato | De qué | Qué sale |
| --- | --- | --- |
| **Estático** | Una foto o un cuadro de un video | WebP de 512 × 512, menos de 100 KB, fondo transparente |
| **Animado** | Un video (sin sonido) | WebP animado de 512 × 512, hasta 10 s y 500 KB. También se puede bajar como video |
| **Con sonido** | Un video | Video MP4 cuadrado con su sonido, para terminarlo en el editor de stickers de WhatsApp |

WhatsApp solo deja agregar sonido a un sticker desde su propio editor, a partir de un video. Por eso, en el formato con sonido, Steeky te prepara el video (recortado, cuadrado, con texto y borde) y el sonido se agrega en WhatsApp: stickers → **Crear** → elegís el video → botón de sonido → **sonido original**.

<p>
  <img src="docs/video-formatos.png" alt="Steeky con un video cargado: selector de formato y tramo" width="280">
  <img src="docs/mis-stickers-carpetas.png" alt="Mis stickers con carpetas" width="280">
</p>

## Pasar los stickers a WhatsApp

- **Desde la compu:** en WhatsApp Web, abrí tu chat con vos mismo → Adjuntar → **Sticker** → elegí el archivo. Después, en el celu, tocá el sticker y elegí **Agregar a Favoritos**.
- **Desde el celu:** tocá **Compartir** y mandátelo. Si llega como foto, en WhatsApp andá a los stickers → **Crear sticker** y elegí el PNG.
- **Paquetes enteros (Android):** con la [app Steeky](https://github.com/Klausstin/steeky/releases/latest/download/steeky.apk), una carpeta entra a WhatsApp como paquete, como con cualquier app de stickers. La app es esta misma página, pero puede hablar con WhatsApp: al guardar un sticker (o en **Mis stickers**) tocás **Agregar a WhatsApp** y WhatsApp pregunta si lo agregás. Cada paquete lleva de 3 a 30 stickers, sin mezclar quietos con animados (si hace falta, Steeky arma varios). Los de sonido no pueden ir en paquetes. La app no está en la Play Store, así que Android pide permiso para instalarla. En iPhone no se puede: Apple no deja instalar apps por fuera de su tienda.
- **Stickers hechos en Chrome:** en **Mis stickers** → **Agregar a WhatsApp** → **Pasar a la app Steeky**, y en el menú elegís **Steeky** (no WhatsApp: le llegaría solo una imagen que explica que es un paquete).

### Traer los stickers que ya tenés en WhatsApp

En Android, WhatsApp los guarda en `Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Stickers`. En Steeky: **Mis stickers → Importar** y elegís los archivos de esa carpeta. En iPhone, WhatsApp no deja sacarlos como archivos.

## Tenerla como app

En Android, instalá la [app Steeky](https://github.com/Klausstin/steeky/releases/latest/download/steeky.apk): además agrega los paquetes directo a WhatsApp. En iPhone, abrí el link y elegí **Agregar a pantalla de inicio** en el menú del navegador. Funciona aunque no haya señal (salvo el recorte automático la primera vez).

## Para correrla en tu compu

No hace falta instalar nada: son archivos estáticos.

```
python -m http.server 5178
```

Y abrís http://localhost:5178.

## Cómo está armada

| Archivo | Qué hace |
| --- | --- |
| `index.html`, `styles.css` | La página y su diseño |
| `js/app.js` | El editor: foto, video, herramientas y guardado |
| `js/render.js` | Dibuja el sticker: imagen, formas, borde, sombra y texto |
| `js/cutout.js` | Recorte automático, varita y máscaras |
| `js/video.js` | Abrir videos, sacar cuadros y grabar el video con sonido |
| `js/export.js` | WebP (estático y animado), MP4, ZIP, descargar y compartir |
| `js/library.js` | Mis stickers: carpetas, filtros, importar y mover |
| `js/store.js` | Guardado en el navegador (IndexedDB) |
| `js/whatsapp.js` | «Agregar a WhatsApp»: arma los paquetes y se los pasa a la app de Android |
| `js/native.js` | El puente con la app de Android: guardar en la galería, compartir y agregar paquetes |
| `android/` | La app Steeky de Android: la página adentro, más lo que agrega los paquetes a WhatsApp (ver [android/README.md](android/README.md)) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Para instalarla como app, usarla sin señal y la vista previa del link (`icons/og.png`) |

## Marca

- **Color:** violeta azulado `#4d38f0`, con la estrellita en amarillo `#ffd23f`.
- **Logo "Troquel":** la palabra *steeky* recortada como un sticker, con borde blanco, sombra plana y un poquito inclinada. La letra es [Lilita One](https://fonts.google.com/specimen/Lilita+One).

Librerías que se cargan desde jsDelivr: [@imgly/background-removal](https://github.com/imgly/background-removal-js) (recorte con IA) y [@jsquash/webp](https://github.com/jamsinclair/jSquash) (WebP en navegadores que no lo traen, como Safari).

## Licencia

[AGPL-3.0](LICENSE), la misma que la librería de recorte que usa.
