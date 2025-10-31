import { BASE_CURRENCY } from "./Engine";

export interface Order {
    price: number;
    quantity: number;
    orderId: string;
    filled: number;
    side: "buy" | "sell";
    userId: string;
}

export interface Fill {
    price: string;
    qty: number;
    tradeId: number;
    otherUserId: string;
    markerOrderId: string;
     taker?:"buy" | "sell"
}

export class Orderbook {
    bids: Order[] = [];
    asks: Order[] = [];
    baseAsset: string;
    quoteAsset: string = BASE_CURRENCY;
    lastTradeId: number;
    currentPrice: number;


    private bidDepth: Map<number, number> = new Map();
    private askDepth: Map<number, number> = new Map();


    constructor(bids: Order[], asks: Order[], baseAsset: string, lastTradeId: number, currentPrice: number) {
        this.bids = bids;
        this.asks = asks;
        this.baseAsset = baseAsset;
        this.lastTradeId = lastTradeId || 0;
        this.currentPrice = currentPrice || 0;
    }

    ticker() {
        return `${this.baseAsset}_${this.quoteAsset}`;
    }

    getSnapshot() {
        return {
            baseAsset: this.baseAsset,
            bids: this.bids,
            asks: this.asks,
            lastTradeId: this.lastTradeId,
            currentPrice: this.currentPrice
        }
    }
    insertSortedBids(order: Order) {
        let index = this.bids.findIndex(b => b.price < order.price); // find the smallest index where the new order's price is greater
        if (index !== -1) {
            this.bids.splice(index, 0, order); // insert the new order at that index without removing any elements (0)
        } else {
            this.bids.push(order);
        }
        this.bidDepth.set(order.price, (this.bidDepth.get(order.price) || 0) + order.quantity);
    }

    insertSortedAsks(order: Order) {
        let index = this.asks.findIndex(a => a.price > order.price);
        if (index !== -1) {
            this.asks.splice(index, 0, order);
        } else {
            this.asks.push(order);
        }
        this.askDepth.set(order.price, (this.askDepth.get(order.price) || 0) + order.quantity);
    }

    addOrder(order: Order): {
        executedQty: number,
        fills: Fill[]
    } {
        if (order.side === "buy") {
            const { executedQty, fills } = this.matchBid(order);
            order.filled = executedQty

            if (order.filled < order.quantity) {
                this.insertSortedBids(order)
            }
            return { executedQty, fills };
        }
        else {
            const { executedQty, fills } = this.matchAsk(order);
            order.filled = executedQty

            if (order.filled < order.quantity) {
                this.insertSortedAsks(order)
            }
            return { executedQty, fills };
        }

    }


    matchBid(order: Order): { fills: Fill[], executedQty: number } {
        const fills: Fill[] = [];
        let executedQty = 0;
        for (let i = 0; i < this.asks.length; i++) {
            const ask = this.asks[i];
            if (ask!.price <= order.price && executedQty < order.quantity && ask?.userId !== order.userId) {
                const availableQty = ask!.quantity - ask!.filled;
                if (availableQty <= 0) continue;

                const yetToFillQty = order.quantity - executedQty;
                const filledQty = Math.min(yetToFillQty, availableQty);
                executedQty += filledQty;
                ask!.filled += filledQty;

                this.askDepth.set(
                    this.asks[i]!.price,
                    (this.askDepth.get(this.asks[i]!.price) || 0) - filledQty
                );
                if (this.askDepth.get(this.asks[i]!.price)! <= 0) {
                    this.askDepth.delete(this.asks[i]!.price);
                }

                fills.push({
                    price: ask!.price.toString(),
                    qty: filledQty,
                    tradeId: ++this.lastTradeId,
                    otherUserId: ask!.userId,
                    markerOrderId: ask!.orderId,
                     taker: "buy"
                });
            }
        }
        for (let i = this.asks.length - 1; i >= 0; i--) {
            //ask.quantity is not changes anywhare so that here it can be compared with ask.filled 
            if (this.asks[i]!.filled === this.asks[i]!.quantity) {
                this.asks.splice(i, 1);

            }
        }
        return { fills, executedQty };
    }

    matchAsk(order: Order): { fills: Fill[], executedQty: number } {
        const fills: Fill[] = [];
        let executedQty = 0;
        for (let i = 0; i < this.bids.length; i++) {
            const bid = this.bids[i];
            if (bid!.price >= order.price && executedQty < order.quantity && bid?.userId !== order.userId) {
                const availableQty = bid!.quantity - bid!.filled;
                if (availableQty <= 0) continue;

                const yetToFillQty = order.quantity - executedQty;
                const filledQty = Math.min(yetToFillQty, availableQty);
                executedQty += filledQty;
                bid!.filled += filledQty;

                this.bidDepth.set(
                    this.bids[i]!.price,
                    (this.bidDepth.get(this.bids[i]!.price) || 0) - filledQty
                );
                if (this.bidDepth.get(this.bids[i]!.price)! <= 0) {
                    this.bidDepth.delete(this.bids[i]!.price);
                }

                fills.push({
                    price: bid!.price.toString(),
                    qty: filledQty,
                    tradeId: ++this.lastTradeId,
                    otherUserId: bid!.userId,
                    markerOrderId: bid!.orderId,
                     taker: "sell"
                });
            }
        }
        for (let i = this.bids.length - 1; i >= 0; i--) {
            if (this.bids[i]!.filled === this.bids[i]!.quantity) {
                this.bids.splice(i, 1);
            }

        }
        return { fills, executedQty };
    }

    cancelBid(order: Order) {
        const index = this.bids.findIndex(b => b.orderId === order.orderId);
        if (index !== -1) {
            const price = this.bids[index]!.price;
            const qty = this.bids[index]!.quantity;
            this.bids.splice(index,1);
            this.bidDepth.set(price, this.bidDepth.get(price)! - qty);
            if (this.bidDepth.get(price)! <= 0) this.bidDepth.delete(price);
            return price;
        }

    }

    cancelAsk(order: Order) {
        const index = this.asks.findIndex(a => a.orderId === order.orderId); // find the index of the order to be removed
        if (index !== -1) {

            const price = this.asks[index]!.price;
            const qty = this.asks[index]!.quantity;

            this.asks.splice(index,1); // remove the order from the array

            //set the askdepth map, reduce the qty of the order which has to be cancelled
            this.askDepth.set(price, this.askDepth.get(price)! - qty);
            if (this.askDepth.get(price)! <= 0) this.askDepth.delete(price);
            return price;
        }

    }

    getOpenOrders(userId: string): Order[] {
        const asks = this.asks.filter(x => x.userId === userId);
        const bids = this.bids.filter(x => x.userId === userId);
        return [...asks, ...bids];
    }

    getDepth() {
        //return as Array of [price, quantity] tuples
        return {
            bids: Array.from(this.bidDepth.entries()).map(([price, qty]) => [price.toString(), qty.toString()]),
            asks: Array.from(this.askDepth.entries()).map(([price, qty]) => [price.toString(), qty.toString()])
        };
    }


}