export class Battery {
    static readonly capacityMAh = 1800;
    static readonly lowPercent = 12;
    static readonly suspendPercent = 4;
	public charging: boolean = true
    usbPower = false;
	public level: number = 1
	public lifetime: number = 3 * 3600
	
    get percent() { return Math.floor(this.level * 100); }
    get isLowBattery() { return this.percent <= Battery.lowPercent; }
	
	get chargingType() {
		return <ChargingEnum>(+(this.charging || (this.usbPower && this.level < 1)));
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
	level: number;
	lifetime: number;
}

