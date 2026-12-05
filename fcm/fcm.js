#!/usr/bin/env node
/**
 * Firebase Cloud Messaging (FCM) can be used to send messages to clients on iOS, Android and Web.
 *
 * This script subscribes to HomA MQTT messages and uses FCM to send messages to clients
 * that are subscribed to the FCM_TOPIC.
 */
var debug = false;
const { parseArgs } = require('util');
const { version } = require('./package.json');
const { values: args } = parseArgs({
	options: {
		help: { type: 'boolean', short: 'h' },
		brokerHost: { type: 'string' },
		brokerPort: { type: 'string' },
		systemId: { type: 'string' }
	},
	strict: false,
	allowPositionals: true
});

if (args.help) {
	console.log(`Firebase Cloud Messaging (FCM) ${version}
Usage: ./fcm.js [options]

Configure in fcm-options.json, via command line parameters or environment variables:
  brokerHost: MQTT broker host (env HOMA_BROKER_HOST)
  brokerPort: MQTT broker port (env HOMA_BROKER_PORT)
  systemId: HomA system ID

Options:
  -h, --help                 Show this help
      --brokerHost <host>    MQTT broker host
      --brokerPort <port>    MQTT broker port
      --systemId <id>        HomA system ID`);
	process.exit(0);
}

const https = require('https');
var fs = require('fs');
var {google} = require('googleapis');
var mqtt = require('mqtt');
const key = require('./service-account.json');
const options = require('./fcm-options.json');
const HOST = 'fcm.googleapis.com';
const PATH = '/v1/projects/' + key.project_id + '/messages:send';
const MESSAGING_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const SCOPES = [MESSAGING_SCOPE];
const FCM_TOPIC = options.topic;

// get HomA MQTT parameters, use 
//   1. command line parameter, 2. fcm-options.json, 3. envnironment variable, 4. default value (only for brokerPort)
const brokerHost = args.brokerHost ?? options.brokerHost ?? process.env.HOMA_BROKER_HOST;
const brokerPort = Number(args.brokerPort ?? (options.brokerPort || process.env.HOMA_BROKER_PORT || '1883'));
const systemId = args.systemId ?? options.systemId;

if (!brokerHost) {
	throw new Error('Missing MQTT broker host. Set --brokerHost, fcm-options.json, or HOMA_BROKER_HOST.');
}
if (!Number.isInteger(brokerPort) || brokerPort < 1 || brokerPort > 65535) {
	throw new Error(`Invalid MQTT broker port: ${brokerPort}. Set --brokerPort, fcm-options.json, or HOMA_BROKER_PORT`);
}
if (!systemId) {
	throw new Error('Missing system ID. Set --systemId or fcm-options.json.');
}

/**
 * Get a valid OAuth access token.
 */
function getAccessToken() {
	return new Promise(function(resolve, reject) {
		var jwtClient = new google.auth.JWT({
			email: key.client_email,
			key: key.private_key,
			scopes: SCOPES
		});
		jwtClient.authorize(function(err, tokens) {
			if (err) {
				reject(err);
				return;
			}
			resolve(tokens.access_token);
		});
	});
}

/**
 * Send HTTP request to FCM with given message.
 *
 * @param {JSON} fcmMessage will make up the body of the request.
 */
function sendFcmMessage(fcmMessage) {
	return getAccessToken().then(function(accessToken) {
		var options = {
			hostname: HOST,
			path: PATH,
			method: 'POST',
			headers: {
				'Authorization': 'Bearer ' + accessToken
			}
		};
		if (debug) console.log("accessToken: %s", accessToken);
		var request = https.request(options, function(resp) {
			resp.setEncoding('utf8');
			resp.on('data', function(data) {
				var response = JSON.parse(data);
				console.log("Message sent to FCM, response: %s", response.name);
			});
		});

		request.on('error', function(err) {
			console.log('Unable to send message to Firebase');
			console.log(err);
		});

		request.write(JSON.stringify(fcmMessage));
		request.end();
	}).catch(function(err) {
		console.error('Unable to get Firebase access token or send message:', err);
	});
}

/**
 * Construct a JSON object that will be used to define the
 * common parts of a notification message that will be sent
 * to any app instance subscribed as well as to Android devices.
 *
 * @param topic to send the message to
 * @param title to send
 * @param body to send
 * @param color of message (null to use default)
 * @param tag notification id to use (null to use default)
 */
function buildMessage(topic, title, body, color, tag) {
	var fcmMessage = {
		'message': {
			'topic': topic,
//			'data': { 'string': 'string' },
			'notification': {
				'title': title,
				'body': body
			}
		}
	};
	var androidConfig = {
		'notification': {
//			'click_action': 'android.intent.action.MAIN',
//			'icon': '',
		}
	};
	if (color != null) {
		androidConfig['notification']['color'] = color;
	}
	if (tag != null) {
		androidConfig['notification']['tag'] = tag;
	}
	fcmMessage['message']['android'] = androidConfig;
	//fcmMessage['message']['apns'] = apnsConfig;
	if (debug) console.log("fcmMessage:\n%s" , JSON.stringify(fcmMessage, null, 2));
	return fcmMessage;
}


// Connects to the broker when the application is started
var mqttClient = mqtt.connect({
	...options.mqtt_connect,
	host: brokerHost,
	port: brokerPort
});

// Called after the connection to the broker is established
mqttClient.on('connect', function() {
	// When a user interacts with a component's control through an interface, the value is published to the '/on' subtopic
	// The component has to echo the value back to the topic without the '/on' so the change is reflected in all other interfaces
	mqttClient.subscribe("/devices/"+ systemId + "/controls/Cistern/on"); // Subscribe to changes of the cistern switch
	mqttClient.subscribe("/devices/"+ systemId + "/controls/Garage door");
});

// Called when a MQTT message for a subscribed topic is received
mqttClient.on('message', function(topic, payload) {
	console.log("MQTT received message: %s = %s", topic, payload);
	if (topic == "/devices/" + systemId + "/controls/Garage door") {
		var color = '#00FF00'; // green
		if (payload == "open") {
			color = '#FF0000'; // red
		}
		sendFcmMessage(buildMessage(FCM_TOPIC, 'Garage door', payload.toString('utf8'), color, '2'));
	}
});

mqttClient.on('error', function(err) {
	console.error('Unable to connect to MQTT broker:', err);
});