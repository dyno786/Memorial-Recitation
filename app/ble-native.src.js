// Native Bluetooth bridge for the Khatam app (iPhone/Android).
// Safari can't use Web Bluetooth, so inside the App Store app ring.html
// uses this instead. On the website it does nothing.
import { BleClient, numbersToDataView } from "@capacitor-community/bluetooth-le";
import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";

if (Capacitor.isNativePlatform()) {
  // Native vibration feedback for counting (Safari on iPhone has none)
  window.KhatamHaptics = {
    tap: () => Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}),
    medium: () => Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {}),
    success: () => Haptics.notification({ type: NotificationType.Success }).catch(() => {})
  };
  window.KhatamBLE = {
    async connect({ service, rx, tx, namePrefixes, onLine, onDisconnect }) {
      await BleClient.initialize({ androidNeverForLocation: true });
      const dev = await BleClient.requestDevice({ optionalServices: [service] , namePrefix: namePrefixes[0] });
      await BleClient.connect(dev.deviceId, () => onDisconnect && onDisconnect());
      let buf = "";
      await BleClient.startNotifications(dev.deviceId, service, tx, (value) => {
        buf += new TextDecoder().decode(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
        const parts = buf.split("\n"); buf = parts.pop();
        parts.forEach(onLine);
      });
      const write = async (str) => {
        const bytes = Array.from(new TextEncoder().encode(str));
        for (let i = 0; i < bytes.length; i += 20) {
          await BleClient.write(dev.deviceId, service, rx, numbersToDataView(bytes.slice(i, i + 20)));
        }
      };
      return { name: dev.name || "Ring", write, disconnect: () => BleClient.disconnect(dev.deviceId) };
    }
  };
}
