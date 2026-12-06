# Steeky Paquetes (Android)

App chiquita que agrega a WhatsApp los paquetes que arma [Steeky](https://klausstin.github.io/steeky/).
Una página web no puede agregar paquetes de stickers: WhatsApp solo los acepta de una app instalada.

## Cómo funciona

1. En Steeky (Mis stickers → una carpeta → **Agregar a WhatsApp**), `js/whatsapp.js` arma los paquetes:
   de 3 a 30 stickers de 512 × 512, quietos y animados por separado, con un ícono de 96 × 96.
2. Chrome deja compartir hasta 10 archivos por vez, así que todo viaja en un solo PNG: la imagen es una
   vista previa y adentro lleva un bloque privado `stKy` con los paquetes
   (el formato está en `BundleReader.java`).
3. La app recibe ese PNG desde el menú Compartir, guarda los paquetes y abre la ventanita de WhatsApp.
4. WhatsApp lee los stickers desde `StickerProvider`, con las rutas y columnas de su
   [ejemplo oficial](https://github.com/WhatsApp/stickers/tree/main/Android).

Si una carpeta se vuelve a mandar, el paquete se actualiza (mismo identificador, sube `image_data_version`).

| Archivo | Qué hace |
| --- | --- |
| `MainActivity.java` | La lista de paquetes; recibe lo que comparte Steeky |
| `BundleReader.java` | Lee el PNG que arma Steeky |
| `PackStore.java` | Guarda los paquetes en el celu |
| `StickerProvider.java` | Le muestra los paquetes a WhatsApp |
| `WhatsApp.java` | Saber si un paquete ya está en WhatsApp y pedir agregarlo |

## Armarla

Hace falta Java 17 y el kit de Android (plataforma 36). En esta compu están en
`C:\Users\Max\.jdks` y `C:\Users\Max\AppData\Local\Android\Sdk` (`local.properties` dice dónde).

```
$env:JAVA_HOME = "$HOME\.jdks\jdk-17.0.21.1+2"
.\gradlew.bat testDebugUnitTest lintDebug assembleRelease
```

La app queda en `app/build/outputs/apk/release/app-release.apk`.

Las pruebas (`app/src/test`) corren en la compu, sin celu. Leen archivos armados por la página real de
Steeky y revisan lo que ve WhatsApp con las mismas reglas que su ejemplo oficial.

### La llave para firmar

La versión para instalar se firma con la llave de `~/.steeky` (`steeky-paquetes.jks` y
`keystore.properties`), que no está en el repo. Hay que guardarla: las versiones nuevas solo se instalan
encima de la vieja si están firmadas con la misma llave.

## Publicar una versión

Subí `versionCode` y `versionName` en `app/build.gradle`, armala y publicá el APK en una versión de
GitHub con el nombre `steeky-paquetes.apk`. Steeky la baja de
`https://github.com/Klausstin/steeky/releases/latest/download/steeky-paquetes.apk`.
