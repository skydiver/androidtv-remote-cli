import EventEmitter from 'events';
import tls from 'tls';
import { remoteMessageManager } from './RemoteMessageManager.js';

const MAX_RECONNECT_ATTEMPTS = 5;

class RemoteManager extends EventEmitter {
  constructor(host, port, certs) {
    super();
    this.host = host;
    this.port = port;
    this.certs = certs;
    this.chunks = Buffer.from([]);
    this.error = null;
    this.reconnectAttempts = 0;
  }

  async start() {
    return new Promise((resolve, reject) => {
      const options = {
        key: this.certs.key,
        cert: this.certs.cert,
        port: this.port,
        host: this.host,
        // Android TV uses self-signed certificates that cannot be verified against a CA.
        // This is required for the protocol to work - the TV and client mutually authenticate
        // using certificates exchanged during the pairing process.
        rejectUnauthorized: false, // lgtm[js/disabling-certificate-validation]
        timeout: 10000,
      };

      console.debug('Start Remote Connect');

      this.client = tls.connect(options, () => {
        //console.debug("Remote connected")
      });

      this.client.on('timeout', () => {
        console.debug('timeout');
        this.client.destroy();
      });

      // Le ping est reçu toutes les 5 secondes
      this.client.setTimeout(10000);

      this.client.on('secureConnect', () => {
        console.debug(this.host + ' Remote secureConnect');
        this.reconnectAttempts = 0;
        resolve(true);
      });

      this.client.on('data', (data) => {
        const buffer = Buffer.from(data);
        this.chunks = Buffer.concat([this.chunks, buffer]);

        if (this.chunks.length > 0 && this.chunks.readInt8(0) === this.chunks.length - 1) {
          const message = remoteMessageManager.parse(this.chunks);

          if (!message.remotePingRequest) {
            //console.debug(this.host + " Receive : " + Array.from(this.chunks));
            console.debug(this.host + ' Receive : ' + JSON.stringify(message.toJSON()));
          }

          if (message.remoteConfigure) {
            this.client.write(
              remoteMessageManager.createRemoteConfigure(
                622,
                'Build.MODEL',
                'Build.MANUFACTURER',
                1,
                'Build.VERSION.RELEASE'
              )
            );
            this.emit('ready');
          } else if (message.remoteSetActive) {
            this.client.write(remoteMessageManager.createRemoteSetActive(622));
          } else if (message.remotePingRequest) {
            this.client.write(
              remoteMessageManager.createRemotePingResponse(message.remotePingRequest.val1)
            );
          } else if (message.remoteImeKeyInject) {
            this.emit('current_app', message.remoteImeKeyInject.appInfo.appPackage);
          } else if (message.remoteImeBatchEdit) {
            console.debug('Receive IME BATCH EDIT' + message.remoteImeBatchEdit);
          } else if (message.remoteImeShowRequest) {
            console.debug('Receive IME SHOW REQUEST' + message.remoteImeShowRequest);
          } else if (message.remoteVoiceBegin) {
            //console.debug("Receive VOICE BEGIN" + message.remoteVoiceBegin);
          } else if (message.remoteVoicePayload) {
            //console.debug("Receive VOICE PAYLOAD" + message.remoteVoicePayload);
          } else if (message.remoteVoiceEnd) {
            //console.debug("Receive VOICE END" + message.remoteVoiceEnd);
          } else if (message.remoteStart) {
            this.emit('powered', message.remoteStart.started);
          } else if (message.remoteSetVolumeLevel) {
            this.emit('volume', {
              level: message.remoteSetVolumeLevel.volumeLevel,
              maximum: message.remoteSetVolumeLevel.volumeMax,
              muted: message.remoteSetVolumeLevel.volumeMuted,
              playerModel: message.remoteSetVolumeLevel.playerModel,
            });
            //console.debug("Receive SET VOLUME LEVEL" + message.remoteSetVolumeLevel.toJSON().toString());
          } else if (message.remoteSetPreferredAudioDevice) {
            //console.debug("Receive SET PREFERRED AUDIO DEVICE" + message.remoteSetPreferredAudioDevice);
          } else if (message.remoteError) {
            //console.debug("Receive REMOTE ERROR");
            this.emit('error', { error: message.remoteError });
          } else {
            console.debug('What else ?');
          }
          this.chunks = Buffer.from([]);
        }
      });

      this.client.on('close', async (hasError) => {
        console.info(this.host + ' Remote Connection closed ', hasError);
        const errorCode = this.error?.code ?? 'UNKNOWN';

        if (hasError) {
          reject(errorCode);
          if (errorCode === 'ECONNRESET') {
            this.emit('unpaired');
          } else if (errorCode === 'ECONNREFUSED') {
            // Device not ready yet, retry
            await this.attemptReconnect();
          } else if (errorCode === 'EHOSTDOWN') {
            // Device is down, do nothing
          } else {
            // Unknown error, attempt reconnect
            await this.attemptReconnect();
          }
        } else {
          // No error, reconnect to maintain connection
          await this.attemptReconnect();
        }
      });

      this.client.on('error', (error) => {
        console.error(this.host, error);
        this.error = error;
      });
    });
  }

  sendPower() {
    this.client.write(
      remoteMessageManager.createRemoteKeyInject(
        remoteMessageManager.RemoteDirection.SHORT,
        remoteMessageManager.RemoteKeyCode.KEYCODE_POWER
      )
    );
  }

  sendKey(key, direction) {
    this.client.write(remoteMessageManager.createRemoteKeyInject(direction, key));
  }

  sendAppLink(app_link) {
    this.client.write(remoteMessageManager.createRemoteRemoteAppLinkLaunchRequest(app_link));
  }

  async attemptReconnect() {
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.error(
        `${this.host} Max reconnection attempts (${MAX_RECONNECT_ATTEMPTS}) reached, giving up`
      );
      this.emit('error', 'Max reconnection attempts reached');
      return;
    }

    this.reconnectAttempts++;
    console.debug(
      `${this.host} Reconnecting (attempt ${this.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`
    );

    await new Promise((resolve) => setTimeout(resolve, 1000));
    await this.start().catch((error) => {
      console.error(error);
    });
  }

  stop() {
    this.client.destroy();
  }
}

export { RemoteManager };
