# NubeMóvil para Android (APK)

La app nativa es la misma app web empaquetada con Capacitor, con tres añadidos:

- **Cálculo en segundo plano.** Al pulsar «Calcular» arranca un servicio en primer plano con una notificación de progreso. Puedes apagar la pantalla o cambiar de app y el cálculo sigue. Al terminar, si no estás en la app, llega el aviso «Nube de puntos lista».
- **Focal real de la cámara.** Se lee de Android (Camera2: focal y tamaño del sensor, o la calibración del fabricante si existe) y se usa en lugar de los 26 mm por defecto. «Calibrar cámara» sigue funcionando y tiene prioridad.
- **Exportar.** Los PLY/LAS se guardan en `Descargas/NubeMovil`. «Exportar fotos» abre el menú de compartir de Android.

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
