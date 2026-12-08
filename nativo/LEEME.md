# NubeMóvil para Android (APK)

La app nativa es la misma app web empaquetada con Capacitor, con estos añadidos:

- **Cálculo en segundo plano.** Al pulsar «Calcular» arranca un servicio en primer plano con una notificación de progreso. Puedes apagar la pantalla o cambiar de app y el cálculo sigue. Al terminar, si no estás en la app, llega el aviso «Nube de puntos lista».
- **Focal real de la cámara.** Se lee de Android (Camera2: focal y tamaño del sensor, o la calibración del fabricante si existe) y se usa en lugar de los 26 mm por defecto. «Calibrar cámara» sigue funcionando y tiene prioridad.
- **Exportar.** Los PLY/LAS se guardan en `Descargas/NubeMovil`. «Exportar fotos» abre el menú de compartir de Android.

## Parcela circular con ARCore

En el modo parcela, si el móvil admite ARCore (la mayoría de Android de gama media y alta), la cámara pasa a ser la de ARCore y la app sabe dónde está el móvil respecto al centro:

1. Crea la parcela («🎯 Nueva parcela de campo») y pulsa «Activar en la cámara».
2. Si es la primera vez, Android puede pedir instalar «Servicios de Google Play para RA». Instálalo y vuelve a abrir la cámara.
3. Mueve un poco el móvil hasta que arriba ponga «seguimiento OK».
4. Ponte junto al jalón central con el móvil pegado a él, a la altura a la que lo vas a llevar, y pulsa «📍 Marcar centro».
5. Aléjate hasta la primera vuelta. La guía muestra la distancia real al centro («aléjate / acércate»), cuánto has avanzado en la vuelta y si tienes que girar para mirar al centro. Dispara cuando esté en verde, o activa el disparo automático (A).

Si se pierde el seguimiento (poca luz, poca textura, movimiento brusco), la app avisa y sigue con el giróscopo. Si la parcela tiene marcador en el jalón, la distancia se mide con el marcador hasta que vuelva el seguimiento.

Cada foto guarda su posición y orientación de ARCore y la focal exacta de esa imagen. Las fotos de ARCore suelen ser de 1920×1080, algo menos que las de la cámara web (1920×1440). Si prefieres la cámara normal: en la consola del navegador o con `localStorage.setItem('nubemovil.sinAR','1')`.

## Instalar en el móvil

1. Abre en el móvil https://github.com/rlrobledo-jccm/nubemovil/releases/download/android-ultima/nubemovil.apk (o la página https://github.com/rlrobledo-jccm/nubemovil/releases/tag/android-ultima).
2. Cuando termine la descarga, toca el fichero. Android pedirá permitir «Instalar apps desconocidas» para el navegador: actívalo y vuelve atrás.
3. Pulsa «Instalar». Si Google Play Protect avisa de que la app es desconocida, elige «Instalar de todas formas».
4. Abre NubeMóvil y acepta los permisos de cámara, ubicación y notificaciones.

Para actualizar, descarga e instala el APK nuevo encima: los levantamientos guardados se conservan (todas las compilaciones llevan la misma firma).

Si el móvil es Xiaomi, Huawei, Oppo o similar y aun así se corta el cálculo con la pantalla apagada: Ajustes → Apps → NubeMóvil → Batería → «Sin restricciones».

Los levantamientos de la app web (navegador) no pasan solos a la app nativa: son almacenamientos distintos. Usa «Exportar fotos» en el navegador si quieres conservarlos.

## Compilar

Cada push a `main` (o a ramas `claude/**`) que toque la web o `nativo/` lanza el workflow `.github/workflows/android.yml`, que publica el APK en la versión `android-ultima` y lo deja también en la rama `apk` junto con el registro de compilación.

En local (con Android SDK y Node 24):

```
cd nativo
npm ci
npm run sync
cd android && ./gradlew assembleDebug
```

La firma `app/nubemovil-pruebas.keystore` es solo para instalar a mano; para Google Play habría que crear una firma de publicación aparte y no subirla al repositorio.
