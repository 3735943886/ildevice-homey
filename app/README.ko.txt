IL Device는 MQTT로 스스로를 설명하는 기기를 Homey로 가져옵니다. 각 기기는 ildevice 규약에 따라 자신이 가진 기능을 설명하는 descriptor를 발행하고, 앱은 이를 알맞은 제어, 측정값, Flow 카드를 갖춘 Homey 기기로 만듭니다. 기기가 descriptor를 바꾸면 Homey 기기도 따라 바뀝니다.

앱 설정 화면에서 Homey가 사용 중인 MQTT 브로커에 접속할지, 직접 브로커가 될지, 그리고 어떤 토픽 prefix를 읽을지 고르세요. 그다음 Homey에서 기기를 추가할 때 종류를 고르거나 "모든 IL 기기"를 고르면 기기가 나타납니다.
