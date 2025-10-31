import fs from "fs";
import { RedisManager } from "../RedisManager";
import { ORDER_UPDATE, TRADE_ADDED } from "../types/index";
import {
  CANCEL_ORDER,
  CREATE_ORDER,
  GET_BALANCE,
  GET_DEPTH,
  GET_OPEN_ORDERS,
  type MessageFromApi,
  ON_RAMP,
} from "../types/fromApi";
import { type Fill, type Order, Orderbook } from "./Orderbook";
import "dotenv/config";

export const BASE_CURRENCY = "INR";

interface UserBalance {
  [key: string]: {
    //key = BASE_CURRENCY
    available: number;
    locked: number;
  };
}

export class Engine {
  private orderbooks: Orderbook[] = [];
  private balances: Map<string, UserBalance> = new Map();

  constructor() {
    let snapshot = null;
    try {
      if (process.env.WITH_SNAPSHOT === "1") {
        snapshot = fs.readFileSync("./snapshot.json");
      }
    } catch (err) {
      console.log("No snapshot found , starting fresh");
    }
    if (snapshot) {
      const snapshotSnap = JSON.parse(snapshot.toString());
      this.orderbooks = snapshotSnap.orderbooks.map(
        (o: any) =>
          new Orderbook(
            o.baseAsset,
            o.bids,
            o.asks,
            o.lastTradeId,
            o.currentPrice
          )
      );
      this.balances = new Map(snapshotSnap.balances);
    } else {
      this.setBaseBalances();
      this.orderbooks = [new Orderbook([], [], `TATA`, 0, 0)];
    }
    setInterval(() => {
      this.saveSnapshot();
    }, 3000); //save every 1s for better durability
  }
  saveSnapshot() {
    const snapshot = {
      orderbooks: this.orderbooks.map((o) => o.getSnapshot()),
      balances: Array.from(this.balances.entries()),
    };
    fs.writeFileSync("./snapshot.json", JSON.stringify(snapshot));
  }


  process({ message, clientId }: { message: MessageFromApi, clientId: string }) {
    switch (message.type) {
        case CREATE_ORDER:
            try {
                const { executedQty, fills, orderId } = this.createOrder(message.data.market, message.data.price, message.data.quantity, message.data.side, message.data.userId);
                RedisManager.getInstance().sendToApi(clientId, {
                    type: "ORDER_PLACED",
                    payload: {
                        orderId,
                        executedQty,
                        fills
                    }
                });
            } catch (e) {
                console.log(e);
                RedisManager.getInstance().sendToApi(clientId, {
                    type: "ORDER_CANCELLED",
                    payload: {
                        orderId: "",
                        executedQty: 0,
                        remainingQty: 0
                    }
                });
            }
            break;
            case CANCEL_ORDER:
              try {
                  const orderId = message.data.orderId;
                  const cancelMarket = message.data.market;
                  const cancelOrderbook = this.orderbooks.find(o => o.ticker() === cancelMarket);
                  const quoteAsset = cancelMarket.split("_")[1];
                  if (!cancelOrderbook) {
                      throw new Error("No orderbook found");
                  }

                  const order = cancelOrderbook.asks.find(o => o.orderId === orderId) || cancelOrderbook.bids.find(o => o.orderId === orderId);
                  if (!order) {
                      console.log("No order found");
                      throw new Error("No order found");
                  }

                  if (order.side === "buy") {
                      const price = cancelOrderbook.cancelBid(order)
                      const leftQuantity = (order.quantity - order.filled) * order.price;
                      //@ts-ignore
                      this.balances.get(order.userId)[BASE_CURRENCY].available += leftQuantity;
                      //@ts-ignore
                      this.balances.get(order.userId)[BASE_CURRENCY].locked -= leftQuantity;
                      if (price) {
                          this.sendUpdatedDepthAt(price.toString(), cancelMarket);
                      }
                  } else {
                      const price = cancelOrderbook.cancelAsk(order)
                      const leftQuantity = order.quantity - order.filled;
                      //@ts-ignore
                      this.balances.get(order.userId)[quoteAsset].available += leftQuantity;
                      //@ts-ignore
                      this.balances.get(order.userId)[quoteAsset].locked -= leftQuantity;
                      if (price) {
                          this.sendUpdatedDepthAt(price.toString(), cancelMarket);
                      }
                  }

                  RedisManager.getInstance().sendToApi(clientId, {
                      type: "ORDER_CANCELLED",
                      payload: {
                          orderId,
                          executedQty: 0,
                          remainingQty: 0
                      }
                  });

              } catch (e) {
                  console.log("Error while cancelling order",);
                  console.log(e);
              }
              break;
          case GET_OPEN_ORDERS:
              try {
                  const openOrderbook = this.orderbooks.find(o => o.ticker() === message.data.market);
                  if (!openOrderbook) {
                      throw new Error("No orderbook found");
                  }
                  const openOrders = openOrderbook.getOpenOrders(message.data.userId);

                  RedisManager.getInstance().sendToApi(clientId, {
                      type: "OPEN_ORDERS",
                      payload: openOrders
                  });
              } catch (e) {
                  console.log(e);
              }
              break;
          case ON_RAMP:
              const userId = message.data.userId;
              const amount = Number(message.data.amount);
              this.onRamp(userId, amount);

              // Send confirmation back
              RedisManager.getInstance().sendToApi(clientId, {
                  type: "ON_RAMP_SUCCESS",
                  payload: {
                      userId,
                      newBalance: (this.balances.get(userId)?.[BASE_CURRENCY]?.available || 0).toString()
                  }
              });
              break;
          case GET_BALANCE:
              const balanceUserId = message.data.userId;

              RedisManager.getInstance().sendToApi(clientId, {
                  type: "GET_BALANCE",
                  payload: {
                      userId: balanceUserId,
                      balance: (this.balances.get(balanceUserId)?.[BASE_CURRENCY]?.available || 0).toString()
                  }
              });
              break;
          case GET_DEPTH:
              try {
                  const market = message.data.market;
                  const orderbook = this.orderbooks.find(o => o.ticker() === market);
                  if (!orderbook) {
                      throw new Error("No orderbook found");
                  }
                  RedisManager.getInstance().sendToApi(clientId, {
                      type: "DEPTH",
                      payload: orderbook.getDepth()
                  });
              } catch (e) {
                  console.log(e);
                  RedisManager.getInstance().sendToApi(clientId, {
                      type: "DEPTH",
                      payload: {
                          bids: [],
                          asks: []
                      }
                  });
              }
              break;

        }
    } 

private createOrder(market: string, price: string, quantity: string, side: "buy" | "sell", userId: string){
    
    const orderbook = this.orderbooks.find(o => o.ticker() === market)
    const baseAsset = market.split("_")[0];
    const quoteAsset = market.split("_")[1];

    if (!orderbook) {
        throw new Error("No orderbook found");
    }
    this.checkAndLockFunds(baseAsset!, quoteAsset!, side, userId, price, quantity);
    const order: Order = {
      price: Number(price),
      quantity: Number(quantity),
      orderId: Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15),
      filled: 0,
      side,
      userId
  }

  const { fills, executedQty } = orderbook.addOrder(order);
  this.updateBalance(userId, baseAsset!, quoteAsset!, side, fills);

  this.createDbTrades(fills, market);
  this.updateDbOrders(order, executedQty, fills, market);
  this.publishWsDepthUpdates(fills, price, side, market);
  this.publishWsTrades(fills, market);
  return { executedQty, fills, orderId: order.orderId };
}

// "maker" = the one whose order was already in the orderbook.

// "taker" = the one who just placed a new order and took existing liquidity.

createDbTrades(fills: Fill[], market: string) {
  fills.forEach(fill => {
      RedisManager.getInstance().pushMessage({
          type: TRADE_ADDED,
          data: {
              market: market,
              id: fill.tradeId.toString(),
              isBuyerMaker:fill.taker === 'sell', 
              price: fill.price,
              quantity: fill.qty.toString(),
              quoteQuantity: (fill.qty * Number(fill.price)).toString(),
              timestamp: Date.now()
          }
      });
  });
}

sendUpdatedDepthAt(price: string, market: string) {
  const orderbook = this.orderbooks.find(o => o.ticker() === market);
  if (!orderbook) {
      return;
  }
  const depth = orderbook.getDepth();
  const updatedBids = depth?.bids.filter(x => x[0] === price);
  const updatedAsks = depth?.asks.filter(x => x[0] === price);

  RedisManager.getInstance().publishMessage(`depth@${market}`, {
      stream: `depth@${market}`,
      data: {
          a: updatedAsks.length ? updatedAsks : [[price, "0"]],
          b: updatedBids.length ? updatedBids : [[price, "0"]],
          e: "depth"
      }
  });
}

onRamp(userId: string, amount: number) {
  const userBalance = this.balances.get(userId);
  if (!userBalance) {
      this.balances.set(userId, {
          [BASE_CURRENCY]: {
              available: amount,
              locked: 0
          }
      });
  } else {
      userBalance[BASE_CURRENCY]!.available += amount;
  }
}


updateDbOrders(order: Order, executedQty: number, fills: Fill[], market: string) {
 // Notify the taker (the user who just placed this order)
  // This represents the incoming order that triggered the trades
  RedisManager.getInstance().pushMessage({
      type: ORDER_UPDATE,
      data: {
          orderId: order.orderId,
          executedQty: executedQty,
          market: market,
          price: order.price.toString(),
          quantity: order.quantity.toString(),
          side: order.side,
      }
  });
 // Notify all makers (users whose existing orders got matched)
  // Each fill corresponds to one maker order that got executed fully/partially
  fills.forEach(fill => {
      RedisManager.getInstance().pushMessage({
          type: ORDER_UPDATE,
          data: {
              orderId: fill.markerOrderId,
              executedQty: fill.qty
          }
      });
  });
}

publishWsTrades(fills: Fill[] ,market: string) {
  fills.forEach(fill => {
      RedisManager.getInstance().publishMessage(`trade@${market}`, {
          stream: `trade@${market}`,
          data: {
              e: "trade",
              t: fill.tradeId,
              m: fill.taker == 'sell', // TODO: Is this right?
              p: fill.price,
              q: fill.qty.toString(),
              s: market,
          }
      });
  });
}

private checkAndLockFunds(baseAsset:string, quoteAsset:string, side: "buy" | "sell", userId: string,price:string,quantity:string){
    if(side === "buy"){
        const quoteBalance = this.getAssetBalance(userId,quoteAsset);
        if(quoteBalance.available < (Number(quantity)*Number(price))){
            throw new Error("Insufficient funds");
        }
        quoteBalance.available = quoteBalance.available - (Number(quantity)*Number(price))
        quoteBalance.locked = quoteBalance.locked + (Number(quantity)*Number(price))
    }else{
        const baseBalance = this.getAssetBalance(userId,baseAsset);
        if(baseBalance.available < (Number(quantity))){
            throw new Error("Insufficient funds");
        }
        baseBalance.available = baseBalance.available - (Number(quantity));
        baseBalance.locked = baseBalance.locked +  (Number(quantity));
    }
}

updateBalance(userId: string, baseAsset: string, quoteAsset: string, side: "buy" | "sell", fills: Fill[]) {
  if (side === "buy") {
      fills.forEach(fill => {
          // Update quote asset balance 
          //  eg:SELLER =  INR + , TATA - 
          //     BUYER = INR-, TATA +
          //@ts-ignore
          this.balances.get(fill.otherUserId)[quoteAsset].available = this.balances.get(fill.otherUserId)?.[quoteAsset].available + (fill.qty * fill.price);

          //@ts-ignore
          this.balances.get(userId)[quoteAsset].locked = this.balances.get(userId)?.[quoteAsset].locked - (fill.qty * fill.price);

          // Update base asset balance

          //@ts-ignore
          this.balances.get(fill.otherUserId)[baseAsset].locked = this.balances.get(fill.otherUserId)?.[baseAsset].locked - fill.qty;

          //@ts-ignore
          this.balances.get(userId)[baseAsset].available = this.balances.get(userId)?.[baseAsset].available + fill.qty;

      });

  } else {
      fills.forEach(fill => {
          // Update quote asset balance
           //  eg:SELLER =  INR - , TATA + 
          //     BUYER = INR+ , TATA -
          //@ts-ignore
          this.balances.get(fill.otherUserId)[quoteAsset].locked = this.balances.get(fill.otherUserId)?.[quoteAsset].locked - (fill.qty * fill.price);

          //@ts-ignore
          this.balances.get(userId)[quoteAsset].available = this.balances.get(userId)?.[quoteAsset].available + (fill.qty * fill.price);

          // Update base asset balance

          //@ts-ignore
          this.balances.get(fill.otherUserId)[baseAsset].available = this.balances.get(fill.otherUserId)?.[baseAsset].available + fill.qty;

          //@ts-ignore
          this.balances.get(userId)[baseAsset].locked = this.balances.get(userId)?.[baseAsset].locked - (fill.qty);

      });
  }
}


private getAssetBalance(userId: string, asset: string) {
    const userBalance = this.balances.get(userId);
    if (!userBalance) throw new Error(`User ${userId} not found`);
    const assetBalance = userBalance[asset];
    if (!assetBalance) throw new Error(`Asset ${asset} not found for user ${userId}`);
    return assetBalance;
  }



  //set initial balances for testing
  setBaseBalances() {
    this.balances.set("1", {
      [BASE_CURRENCY]: {
        available: 10000000,
        locked: 0,
      },
      TATA: {
        available: 10000000,
        locked: 0,
      },
    });

    this.balances.set("2", {
      [BASE_CURRENCY]: {
        available: 10000000,
        locked: 0,
      },
      TATA: {
        available: 10000000,
        locked: 0,
      },
    });

    this.balances.set("5", {
      [BASE_CURRENCY]: {
        available: 10000000,
        locked: 0,
      },
      TATA: {
        available: 10000000,
        locked: 0,
      },
    });
  }
}
