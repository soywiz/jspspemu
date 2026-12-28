export class Battery {
    static readonly capacityMAh = 1800;
    static readonly lowPercent = 12;
    static readonly suspendPercent = 4;
	present = true;
	public charging: boolean = true
    acSupplied?: boolean;
    acChargingAllowed = true;
    usbChargingAllowed?: boolean;
    usbPower = false;
	public level: number = 1
	public lifetime: number = 3 * 3600
	
    get percent() { return Math.floor(this.level * 100); }
    get isPresent() { return this.present !== false; }
    get isLowBattery() { return this.isPresent && this.percent <= Battery.lowPercent; }
    get isAcSupplied() { return this.acSupplied ?? this.charging; }
    get isChargingOnAc() { return this.isAcSupplied && this.charging && this.acChargingAllowed !== false; }
	
	get chargingType() {
		if (!this.isPresent) return ChargingEnum.NotCharging;
		const charging = this.isAcSupplied ? this.isChargingOnAc : this.usbPower && this.level < 1;
		return charging ? ChargingEnum.Charging : ChargingEnum.NotCharging;
	}
	
	get iconStatus() {
        const level = this.level;
        if (level < 0.15) return BatteryStatusEnum.VeryLow;
		if (level < 0.30) return BatteryStatusEnum.Low;
		if (level < 0.80) return BatteryStatusEnum.PartiallyFilled;
		return BatteryStatusEnum.FullyFilled;
	}
}

export enum ChargingEnum {
	NotCharging = 0,
	Charging = 1,
}

export enum BatteryStatusEnum {
	VeryLow = 0,
	Low = 1,
	PartiallyFilled = 2,
	FullyFilled = 3,
}

export interface BatteryInfo {
	charging: boolean;
    present?: boolean;
    acSupplied?: boolean;
	level: number;
	lifetime: number;
}

