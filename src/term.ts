import { Container } from "./layout";

export default new class Term implements Container {
    get x(): number {
        return 0;
    }
    
    get y(): number {
        return 0;
    }

    get width() {
        return process.stdout.columns ?? 80;
    }

    get height() {
        return process.stdout.rows ?? 24;
    }
};