import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { FCM } from '@capacitor-community/fcm';

const TOPIC_NAME = 'all_users';

export async function initPushNotifications() {
  // Web/browser wala run wenne na; Android/iOS native app ekata witharai
  if (!Capacitor.isNativePlatform()) return;

  try {
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === 'prompt') {
      perm = await PushNotifications.requestPermissions();
    }
    if (perm.receive !== 'granted') {
      console.warn('Push notification permission not granted');
      return;
    }

    await PushNotifications.register();
    await FCM.subscribeTo({ topic: TOPIC_NAME });
    console.log(`Subscribed to FCM topic: ${TOPIC_NAME}`);

    PushNotifications.addListener('pushNotificationReceived', (notification) => {
      console.log('Push received in foreground:', notification);
    });

    PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
      console.log('Push tapped:', action.notification);
    });
  } catch (err) {
    console.error('Push setup failed:', err);
  }
}
