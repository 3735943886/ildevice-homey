IL Device brings devices that describe themselves over MQTT into Homey. Each device publishes a descriptor of what it has, following the ildevice convention, and the app turns it into a Homey device with matching controls, readings and Flow cards. When a device changes its descriptor, its Homey device follows.

On the app's settings page, choose whether Homey connects to your MQTT broker or acts as the broker itself, and which topic prefixes to read. Devices then appear when you add a device in Homey: choose their kind, or Any IL device to see them all.
