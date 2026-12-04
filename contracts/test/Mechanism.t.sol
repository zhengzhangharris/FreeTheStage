// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Mechanism} from "../Mechanism.sol";

interface Vm {
    function prank(address) external;
    function deal(address, uint256) external;
    function expectRevert(bytes calldata) external;
}

contract MechanismTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Mechanism m;
    address seller = address(0x5e11);
    address b1 = address(0xb1);
    address b2 = address(0xb2);
    bytes32 salt = keccak256("salt");
    uint256 id;
    uint256 U;

    function setUp() public {
        m = new Mechanism();
        U = m.UNIT();
        vm.deal(b1, 1000 * U);
        vm.deal(b2, 1000 * U);
        bytes32 c = m.commitment(150, salt);
        vm.prank(seller);
        id = m.open(true, address(this), Mechanism.Rules(3, 100, 400, 10), c);
        vm.prank(b1);
        m.join(id, keccak256(abi.encodePacked(uint256(300), salt)));
        vm.prank(b2);
        m.join(id, keccak256(abi.encodePacked(uint256(250), salt)));
    }

    function _bid(address who, uint8 round, uint256 price, uint256 value) internal {
        vm.prank(who);
        m.bid{value: value}(id, round, price);
    }

    function test_dealPaysSellerRefundsRestAndMints() public {
        _bid(b1, 1, 200, 200 * U);
        _bid(b2, 1, 210, 210 * U);
        _bid(b1, 2, 230, 30 * U);
        m.settle(id, b1, true, 230, "A", "B");
        require(seller.balance == 230 * U, "seller paid");
        require(b1.balance == 1000 * U - 230 * U, "winner pays price only");
        require(b2.balance == 1000 * U, "loser refunded");
        require(address(m).balance == 0, "nothing stuck");
        require(m.ownerOf(id) == seller, "nft to seller");
        Mechanism.Negotiation memory n = m.get(id);
        require(n.buyer == b1 && n.seller == seller && n.price == 230 && n.buyerGrade == "B", "outcome");
    }

    function test_overEscrowIsRefundedToWinner() public {
        _bid(b1, 1, 200, 300 * U);
        m.settle(id, b1, true, 200, "A", "A");
        require(b1.balance == 800 * U && seller.balance == 200 * U, "pays 200, gets 100 back");
    }

    function test_noDealRefundsEverything() public {
        _bid(b1, 1, 200, 200 * U);
        _bid(b2, 1, 220, 220 * U);
        m.settle(id, address(0), false, 0, "C", "C");
        require(b1.balance == 1000 * U && b2.balance == 1000 * U && seller.balance == 0, "all refunded");
        vm.expectRevert(bytes("no token"));
        m.ownerOf(id);
    }

    function test_bidMustBeBacked() public {
        vm.prank(b1);
        vm.expectRevert(bytes("escrow too low"));
        m.bid{value: 100 * U}(id, 1, 200);
    }

    function test_sellerBidsWithoutEscrowAndOutsidersCannotBid() public {
        _bid(seller, 1, 380, 0);
        vm.prank(address(0xdead));
        vm.expectRevert(bytes("not a party"));
        m.bid(id, 1, 200);
    }

    function test_onlyRefereeSettles() public {
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.settle(id, b1, false, 0, "A", "A");
    }

    function test_revealChecksCommitment() public {
        m.settle(id, address(0), false, 0, "C", "C");
        vm.prank(b1);
        vm.expectRevert(bytes("bad reveal"));
        m.reveal(id, 301, salt);
        vm.prank(b1);
        m.reveal(id, 300, salt);
        require(m.revealed(id, b1), "revealed");
    }

    function test_buyerOpenerEscrows() public {
        address bb = address(0xbb);
        vm.deal(bb, 1000 * U);
        vm.prank(bb);
        uint256 id2 = m.open(false, address(this), Mechanism.Rules(3, 100, 400, 10), bytes32(uint256(1)));
        vm.prank(seller);
        m.join(id2, bytes32(uint256(2)));
        vm.prank(seller);
        m.bid(id2, 1, 250);
        vm.prank(bb);
        m.bid{value: 250 * U}(id2, 1, 250);
        m.settle(id2, seller, true, 250, "A", "A");
        require(seller.balance == 250 * U && m.ownerOf(id2) == seller, "seller paid, nft");
    }

    function test_mockRevenueSplit() public {
        _bid(b1, 1, 220, 220 * U);
        m.settle(id, b1, true, 220, "A", "B");
        m.reportRevenue(id, 1000);
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.reportRevenue(id, 1);
    }

    function test_tokenUriIsOnChainJson() public {
        _bid(b1, 1, 220, 220 * U);
        m.settle(id, b1, true, 220, "A", "B");
        require(bytes(m.tokenURI(id)).length > 100, "uri");
    }
}
