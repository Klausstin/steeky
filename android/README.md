# Steeky (Android)

La app de Android de [Steeky](https://klausstin.github.io/steeky/). Es la misma página, abierta adentro de la
app, más lo que una página no puede hacer: agregar paquetes de stickers a WhatsApp. WhatsApp solo acepta
paquetes que vienen de una app instalada (por eso las apps de stickers son apps).

## Cómo funciona

1. `MainActivity` abre la página en un WebView y le pone el puente `window.SteekyApp` (solo a la página de
   Steeky). Del lado de la página está `js/native.js`.
2. Al tocar **Agregar a WhatsApp**, `js/whatsapp.js` arma los paquetes: de 3 a 30 stickers de 512 × 512,
   quietos y animados por separado, con un ícono de 96 × 96. Todo viaja en un solo PNG con un bloque privado
   `stKy` adentro (el formato está en `BundleReader.java`).
3. Por el puente, el PNG llega en pedazos a `Bridge`, que se lo pasa a `PacksActivity`. Esa pantalla guarda los
   paquetes y abre la ventanita de WhatsApp. Con un solo paquete, al agregarlo vuelve sola a Steeky.
4. WhatsApp lee los stickers desde `StickerProvider`, con las rutas y columnas de su
   [ejemplo oficial](https://github.com/WhatsApp/stickers/tree/main/Android).

Desde Chrome también se puede: la página comparte el mismo PNG y en el menú Compartir se elige **Steeky**
(`PacksActivity` lo recibe). La imagen del PNG es una tarjeta que dice qué es, por si alguien lo manda a
WhatsApp por error.

Si una carpeta se vuelve a mandar, el paquete se actualiza (mismo identificador, sube `image_data_version`).

Además, por el puente la página guarda archivos en el celu (fotos y videos en la galería, en la carpeta
Steeky; lo demás en Descargas) y abre el menú Compartir de Android, porque un WebView no sabe descargar ni
compartir solo. El selector de fotos, el botón Atrás y el teclado también los maneja `MainActivity`.

| Archivo | Qué hace |
| --- | --- |
| `MainActivity.java` | Steeky: la página en un WebView, elegir archivos, guardar, compartir y Atrás |
| `Bridge.java` | Los mensajes de la página: recibe archivos en pedazos y dice qué hacer con ellos |
| `PacksActivity.java` | La lista de paquetes; los recibe de la página (o compartidos desde Chrome) y los agrega a WhatsApp |
| `BundleReader.java` | Lee el PNG que arma Steeky |
| `PackStore.java` | Guarda los paquetes en el celu |
| `StickerProvider.java` | Le muestra los paquetes a WhatsApp |
| `WhatsApp.java` | Saber si un paquete ya está en WhatsApp y pedir agregarlo |

La app abre la página publicada en GitHub Pages: los cambios de la página le llegan solos a la app. Si cambian
los mensajes del puente, hay que publicar una app nueva.

## Armarla

Hace falta Java 17 y el kit de Android (plataforma 36). En esta compu están en
`C:\Users\Max\.jdks` y `C:\Users\Max\AppData\Local\Android\Sdk` (`local.properties` dice dónde).

```
$env:JAVA_HOME = "$HOME\.jdks\jdk-17.0.21.1+2"
.\gradlew.bat testDebugUnitTest lintDebug assembleRelease
```

La app queda en `app/build/outputs/apk/release/app-release.apk`.

Las pruebas (`app/src/test`) corren en la compu, sin celu. Leen archivos armados por la página real de
Steeky, revisan lo que ve WhatsApp con las mismas reglas que su ejemplo oficial y prueban el puente.

### La llave para firmar

La versión para instalar se firma con la llave de `~/.steeky` (`steeky-paquetes.jks` y
`keystore.properties`), que no está en el repo. Hay que guardarla: las versiones nuevas solo se instalan
encima de la vieja si están firmadas con la misma llave.

## Publicar una versión

Subí `versionCode` y `versionName` en `app/build.gradle`, armala y publicá el APK en una versión de
GitHub como `steeky.apk` (y también como `steeky-paquetes.apk`, el nombre viejo, para los links que ya
andan por ahí). Steeky la baja de
`https://github.com/Klausstin/steeky/releases/latest/download/steeky.apk`.
